'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Sparkles, Send, Loader2, ExternalLink, Terminal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { toast } from 'sonner';

interface CommandResult {
  id: string;
  prompt: string;
  reply: string;
  actions: Array<{ tool: string; summary: string; link?: string }>;
}

const EXAMPLE_COMMANDS = [
  'Create a flow for payment reminder with 2 polite Hinglish messages',
  'Create a tag called VIP Clients',
  'Create a reminder to follow up on pending payments tomorrow at 11 AM',
  'Create a quick reply for UPI payment instructions',
];

export function AiCommandAssistant() {
  const router = useRouter();
  const [prompt, setPrompt] = useState('');
  const [running, setRunning] = useState(false);
  const [history, setHistory] = useState<CommandResult[]>([]);

  const runCommand = async (cmdText?: string) => {
    const text = (cmdText ?? prompt).trim();
    if (!text || running) return;
    setRunning(true);
    if (!cmdText) setPrompt('');

    try {
      const res = await fetch('/api/ai/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: text }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || 'Command failed');
        return;
      }
      setHistory((prev) => [
        {
          id: `${Date.now()}`,
          prompt: text,
          reply: data.reply || 'Done!',
          actions: data.actions || [],
        },
        ...prev,
      ]);
      toast.success('Command executed!');
    } catch {
      toast.error('Network error executing AI command');
    } finally {
      setRunning(false);
    }
  };

  return (
    <Card className="border-border bg-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Terminal className="h-4 w-4 text-primary" />
          AI Command Assistant (Admin Only)
        </CardTitle>
        <CardDescription>
          Order Wicsa to create Flows, Tags, Reminders, or Quick Replies automatically using your OpenAI key.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap gap-1.5">
          {EXAMPLE_COMMANDS.map((ex) => (
            <button
              key={ex}
              type="button"
              onClick={() => setPrompt(ex)}
              className="rounded-full border border-border bg-muted/50 px-2.5 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
            >
              <Sparkles className="mr-1 inline h-3 w-3 text-primary" />
              {ex}
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runCommand();
          }}
          className="flex gap-2"
        >
          <Input
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="e.g. Create a flow for payment reminder..."
            disabled={running}
            className="flex-1"
          />
          <Button type="submit" disabled={running || !prompt.trim()} className="gap-1.5">
            {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            Run
          </Button>
        </form>

        {history.length > 0 && (
          <div className="space-y-3 pt-2">
            {history.map((item) => (
              <div key={item.id} className="rounded-lg border border-border bg-muted/30 p-3 space-y-2 text-xs">
                <p className="font-semibold text-foreground">&gt; {item.prompt}</p>
                <p className="whitespace-pre-wrap text-muted-foreground">{item.reply}</p>
                {item.actions.some((a) => a.link) && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {item.actions
                      .filter((a) => a.link)
                      .map((a, idx) => (
                        <Button
                          key={idx}
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs gap-1"
                          onClick={() => router.push(a.link!)}
                        >
                          <ExternalLink className="h-3 w-3" />
                          Open
                        </Button>
                      ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
