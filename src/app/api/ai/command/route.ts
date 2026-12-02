import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { decrypt } from '@/lib/whatsapp/encryption';
import { supabaseAdmin } from '@/lib/flows/admin-client';

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'create_flow',
      description: 'Create a new WhatsApp Flow with nodes in the Flows builder.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Short name of the flow' },
          description: { type: 'string', description: 'What the flow does' },
          trigger_type: { type: 'string', enum: ['keyword', 'first_inbound_message', 'manual'] },
          keywords: {
            type: 'array',
            items: { type: 'string' },
            description: 'Trigger keywords if trigger_type is keyword',
          },
          steps: {
            type: 'array',
            description: 'Ordered list of message steps in the flow',
            items: {
              type: 'object',
              properties: {
                text: { type: 'string', description: 'WhatsApp message text to send' },
                delay_seconds: { type: 'number', description: 'Optional delay in seconds before sending (0-60)' },
              },
              required: ['text'],
            },
          },
        },
        required: ['name', 'steps'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_tag',
      description: 'Create a new contact tag / label in the workspace.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          color: { type: 'string', description: 'Hex color like #7c3aed, #10b981, #ef4444' },
        },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_reminder',
      description: 'Create a follow-up reminder / task.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          due_date: { type: 'string', description: 'ISO 8601 date-time string' },
          priority: { type: 'string', enum: ['low', 'medium', 'high'] },
          category: { type: 'string', enum: ['call', 'payment', 'order', 'reminder', 'task'] },
        },
        required: ['title'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_quick_reply',
      description: 'Create a reusable Quick Reply snippet for the Inbox.',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Short slash-command title' },
          content_text: { type: 'string', description: 'Full message text' },
        },
        required: ['title', 'content_text'],
      },
    },
  },
];

export async function POST(request: Request) {
  try {
    // Allow either logged-in Admin/Owner OR ChatGPT Custom GPT with CRON_SECRET Bearer token
    const authHeader = request.headers.get('authorization');
    const cronSecret = process.env.CRON_SECRET;
    let supabase: any;
    let accountId: string;
    let userId: string;

    if (cronSecret && authHeader === `Bearer ${cronSecret}`) {
      supabase = supabaseAdmin();
      const { data: ownerProf } = await supabase
        .from('profiles')
        .select('account_id, user_id')
        .eq('role', 'owner')
        .limit(1)
        .maybeSingle();
      if (!ownerProf?.account_id) {
        return NextResponse.json({ error: 'Workspace owner not found' }, { status: 404 });
      }
      accountId = ownerProf.account_id;
      userId = ownerProf.user_id;
    } else {
      const ctx = await requireRole('admin');
      supabase = ctx.supabase;
      accountId = ctx.accountId;
      userId = ctx.userId;
    }
    const body = await request.json().catch(() => null);
    const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : '';

    if (!prompt) {
      return NextResponse.json({ error: 'Command prompt is required' }, { status: 400 });
    }

    const { data: cfg } = await supabase
      .from('ai_configs')
      .select('provider, model, api_key')
      .eq('account_id', accountId)
      .maybeSingle();

    if (!cfg?.api_key) {
      return NextResponse.json(
        { error: 'OpenAI API key is not configured. Add it in AI Agents → Setup.' },
        { status: 400 },
      );
    }

    const apiKey = decrypt(cfg.api_key);
    const model = cfg.provider === 'openai' && cfg.model ? cfg.model : 'gpt-4o-mini';

    const aiRes = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: 'system',
            content:
              `You are the Wicsa CRM Admin Command Assistant. Today is ${new Date().toISOString()}. ` +
              `When the admin asks you to create a flow, tag, reminder, or quick reply, call the appropriate tool immediately. ` +
              `Write friendly, practical WhatsApp messages (Hinglish/English as appropriate).`,
          },
          { role: 'user', content: prompt },
        ],
        tools: TOOLS,
        tool_choice: 'auto',
      }),
    });

    const aiData = await aiRes.json().catch(() => ({}));
    if (!aiRes.ok) {
      return NextResponse.json(
        { error: aiData?.error?.message || 'OpenAI request failed' },
        { status: 502 },
      );
    }

    const choice = aiData?.choices?.[0]?.message;
    const toolCalls = choice?.tool_calls ?? [];

    if (toolCalls.length === 0) {
      return NextResponse.json({
        success: true,
        reply: choice?.content || 'No action was executed.',
        actions: [],
      });
    }

    const actions: Array<{ tool: string; summary: string; link?: string }> = [];

    for (const tc of toolCalls) {
      const fnName = tc.function?.name;
      const args = JSON.parse(tc.function?.arguments || '{}');

      if (fnName === 'create_flow') {
        const triggerType = args.trigger_type || 'manual';
        const triggerConfig =
          triggerType === 'keyword' && Array.isArray(args.keywords)
            ? { keywords: args.keywords }
            : {};

        const { data: flow, error: flowErr } = await supabase
          .from('flows')
          .insert({
            account_id: accountId,
            user_id: userId,
            name: args.name || 'AI Created Flow',
            description: args.description || '',
            trigger_type: triggerType,
            trigger_config: triggerConfig,
            entry_node_id: 'step_1',
            status: 'draft',
          })
          .select()
          .single();

        if (!flowErr && flow) {
          const steps = Array.isArray(args.steps) ? args.steps : [];
          const nodes = steps.map((s: { text: string; delay_seconds?: number }, idx: number) => ({
            flow_id: flow.id,
            node_key: `step_${idx + 1}`,
            node_type: 'send_message',
            config: {
              text: s.text,
              delay_seconds: s.delay_seconds || 0,
              next_node_key: idx + 1 < steps.length ? `step_${idx + 2}` : null,
            },
          }));
          if (nodes.length > 0) {
            await supabase.from('flow_nodes').insert(nodes);
          }
          actions.push({
            tool: 'create_flow',
            summary: `Created Flow "${flow.name}" with ${nodes.length} step(s) (Draft).`,
            link: `/flows/${flow.id}`,
          });
        }
      } else if (fnName === 'create_tag') {
        const { data: tag, error } = await supabase
          .from('tags')
          .insert({
            account_id: accountId,
            user_id: userId,
            name: args.name,
            color: args.color || '#7c3aed',
          })
          .select()
          .single();
        if (!error && tag) {
          actions.push({ tool: 'create_tag', summary: `Created Tag "${tag.name}".`, link: '/contacts' });
        }
      } else if (fnName === 'create_reminder') {
        const { data: task, error } = await supabase
          .from('tasks')
          .insert({
            account_id: accountId,
            user_id: userId,
            title: args.title,
            due_date: args.due_date || new Date(Date.now() + 24 * 3600_000).toISOString(),
            priority: args.priority || 'medium',
            category: args.category || 'reminder',
            status: 'pending',
          })
          .select()
          .single();
        if (!error && task) {
          actions.push({ tool: 'create_reminder', summary: `Created Reminder "${task.title}".`, link: '/inbox' });
        }
      } else if (fnName === 'create_quick_reply') {
        const { data: qr, error } = await supabase
          .from('quick_replies')
          .insert({
            account_id: accountId,
            user_id: userId,
            title: args.title,
            kind: 'text',
            content_text: args.content_text,
          })
          .select()
          .single();
        if (!error && qr) {
          actions.push({ tool: 'create_quick_reply', summary: `Created Quick Reply "/${qr.title}".`, link: '/inbox' });
        }
      }
    }

    return NextResponse.json({
      success: true,
      reply:
        actions.length > 0
          ? actions.map((a) => `✅ ${a.summary}`).join('\n')
          : 'Could not complete the requested action.',
      actions,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
