import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { api, money } from "../api";
import type { AgentEntry, AgentSession } from "../types";

/** Just enough Markdown for chat replies: paragraphs, lists, **bold**, `code`. */
function Markdown({ text }: { text: string }) {
  const inline = (s: string): ReactNode[] =>
    s.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) =>
      part.startsWith("**") ? <strong key={i}>{part.slice(2, -2)}</strong>
        : part.startsWith("`") ? <code key={i}>{part.slice(1, -1)}</code> : <Fragment key={i}>{part}</Fragment>);
  // runs of consecutive list items become lists; everything else, paragraphs
  const BULLET = /^\s*([-*]|\d+\.)\s/;
  const runs: { list: boolean; lines: string[] }[] = [];
  for (const line of text.trim().split("\n")) {
    if (!line.trim()) { runs.push({ list: false, lines: [] }); continue; }
    const list = BULLET.test(line);
    const last = runs[runs.length - 1];
    if (last && last.list === list && last.lines.length) last.lines.push(line);
    else runs.push({ list, lines: [line] });
  }
  return (
    <>
      {runs.filter((r) => r.lines.length).map((r, i) => r.list
        ? <ul key={i}>{r.lines.map((l, j) => <li key={j}>{inline(l.replace(BULLET, ""))}</li>)}</ul>
        : <p key={i}>{r.lines.map((l, j) => <Fragment key={j}>{j > 0 && <br />}{inline(l.replace(/^#+\s/, ""))}</Fragment>)}</p>)}
    </>
  );
}

function ToolLine({ entry }: { entry: Extract<AgentEntry, { role: "tool" }> }) {
  const mark = entry.ok === null ? "…" : entry.ok ? "✓" : "✕";
  return (
    <div className="agent-tool" data-state={entry.ok === null ? "running" : entry.ok ? "ok" : "denied"}>
      <span aria-hidden="true">{mark}</span> {entry.label}{entry.ok === false && <span className="faint"> (not allowed)</span>}
    </div>
  );
}

interface Props {
  session: AgentSession;
  placeholder: string;
  allowUploads?: boolean;
  empty?: ReactNode;
  /** Prompt starting points: clicking one fills the composer (it isn't sent). */
  starters?: string[];
  toast: (msg: string, error?: boolean) => void;
  /** Offered once the chat has history: start a fresh one. */
  onNewChat?: () => void;
}

const is3mf = (upload: string) => upload.endsWith(".3mf");
/** The name a 3MF was uploaded with (the server prefixes a time and an id). */
const modelName = (upload: string) => upload.replace(/^\d+-[0-9a-f]{8}-/, "");

function ModelChip({ name }: { name: string }) {
  return (
    <span className="agent-file" title={modelName(name)}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M12 3 4 7.5v9L12 21l8-4.5v-9z" /><path d="m4 7.5 8 4.5 8-4.5M12 12v9" /></svg>
      <span>{modelName(name)}</span>
    </span>
  );
}

export function AgentPanel({ session, placeholder, allowUploads, empty, starters, toast, onNewChat }: Props) {
  const [text, setText] = useState("");
  const [uploads, setUploads] = useState<string[]>([]);
  const [uploading, setUploading] = useState(0);
  const [dragging, setDragging] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // the box grows with what's typed (and rewraps with the panel), up to its max-height, then scrolls;
  // a chat read to the bottom stays at the bottom as the box takes room from it
  const following = useRef(true); // read to the bottom, as of the last scroll (a reflow doesn't change it)
  const fit = () => {
    const el = input.current, log = scroller.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
    if (log && following.current) log.scrollTop = log.scrollHeight;
  };
  useLayoutEffect(fit, [text]);
  useEffect(() => {
    let width = input.current?.clientWidth;
    const watch = new ResizeObserver(([e]) => { if (e.contentRect.width !== width) { width = e.contentRect.width; fit(); } });
    if (input.current) watch.observe(input.current);
    return () => watch.disconnect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const base = `/api/agent/${session.id}`;

  useEffect(() => { // follow the conversation
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [session.transcript]);

  const upload = async (files: Iterable<File>) => {
    for (const file of files) {
      const model = /\.3mf$/i.test(file.name); // browsers rarely know a 3MF's type
      if (!model && !file.type.startsWith("image/")) { toast(`${file.name} isn't a photo, an SVG or a 3MF`, true); continue; }
      setUploading((n) => n + 1);
      try {
        const { name } = await api<{ name: string }>(`${base}/uploads`, {
          method: "POST", body: file,
          headers: { "Content-Type": model ? "model/3mf" : file.type, "X-File-Name": encodeURIComponent(file.name) },
        });
        setUploads((u) => [...u, name]);
      } catch (e) { toast((e as Error).message, true); }
      setUploading((n) => n - 1);
    }
  };

  // while Claude works, a message queues: it goes as the next turn once this one ends
  const send = async () => {
    if (!text.trim() && !uploads.length) return;
    // the box empties at once, so what's typed next isn't swept into this message
    const message = { text, uploads };
    setText("");
    setUploads([]);
    try {
      await api(`${base}/messages`, { method: "POST", json: message });
    } catch (e) {
      toast((e as Error).message, true);
      setText((t) => t || message.text); // put it back, unless something new was typed
      setUploads((u) => (u.length ? u : message.uploads));
    }
  };

  const call = (action: "stop" | "undo") =>
    api(`${base}/${action}`, { method: "POST" }).catch((e) => toast(e.message, true));

  // stopping drops the queued follow-ups back into the box, to send or change
  const stop = () => {
    const queue = session.queue ?? [];
    if (queue.length) {
      setText((t) => [...queue.map((q) => q.text.trim()), t.trim()].filter(Boolean).join("\n\n"));
      setUploads((u) => [...queue.flatMap((q) => q.uploads), ...u]);
      input.current?.focus();
    }
    call("stop");
  };
  const unqueue = (queued: string) =>
    api(`${base}/queue/${queued}`, { method: "DELETE" }).catch((e) => toast(e.message, true));
  // interrupt Claude and send this one now
  const sendNow = (queued: string) =>
    api(`${base}/queue/${queued}/send`, { method: "POST" }).catch((e) => toast(e.message, true));

  return (
    <div className={`agent ${dragging ? "agent-drop" : ""}`}
      onDragOver={allowUploads ? (e) => { e.preventDefault(); setDragging(true); } : undefined}
      onDragLeave={allowUploads ? () => setDragging(false) : undefined}
      onDrop={allowUploads ? (e) => { e.preventDefault(); setDragging(false); upload(e.dataTransfer.files); } : undefined}>
      <div className="agent-log" ref={scroller} aria-live="polite"
        onScroll={(e) => { const l = e.currentTarget; following.current = l.scrollHeight - l.scrollTop - l.clientHeight < 4; }}>
        {session.transcript.length === 0 && empty}
        {session.transcript.map((entry, i) => {
          if (entry.role === "user") return (
            <div key={i} className="agent-user">
              {entry.uploads.length > 0 && (
                <div className="agent-photos">{entry.uploads.map((u) => is3mf(u)
                  ? <ModelChip key={u} name={u} />
                  : <img key={u} src={`${base}/uploads/${u}`} alt={u.endsWith(".svg") ? "Attached drawing" : "Attached photo"} />)}</div>
              )}
              {entry.text && <div>{entry.text}</div>}
            </div>
          );
          if (entry.role === "assistant") return entry.text.trim() ? <div key={i} className="agent-reply"><Markdown text={entry.text} /></div> : null;
          if (entry.role === "tool") return <ToolLine key={i} entry={entry} />;
          return <div key={i} className={entry.error ? "agent-note agent-error" : "agent-note"} style={{ whiteSpace: "pre-wrap" }}>{entry.text}</div>;
        })}
        {session.running && <div className="agent-note"><span className="spinner" aria-hidden="true" /> Claude is working…</div>}
        {(session.queue ?? []).map((q) => (
          <div key={q.id} className="agent-user agent-queued">
            {q.uploads.length > 0 && (
              <div className="agent-photos">{q.uploads.map((u) => is3mf(u)
                ? <ModelChip key={u} name={u} />
                : <img key={u} src={`${base}/uploads/${u}`} alt={u.endsWith(".svg") ? "Attached drawing" : "Attached photo"} />)}</div>
            )}
            {q.text && <div>{q.text}</div>}
            <div className="agent-queued-meta">
              <span>Sends when Claude finishes</span>
              <button className="link-btn" onClick={() => sendNow(q.id)} title="Stop Claude and send this now">Send now</button>
              <button className="link-btn" onClick={() => unqueue(q.id)}>Remove</button>
            </div>
          </div>
        ))}
      </div>

      <div className="agent-compose">
        {starters && !session.running && !text && (
          <div className="starters" aria-label="Starting points">
            {starters.map((s) => (
              <button key={s} className="starter" onClick={() => { setText(s); input.current?.focus(); }}>{s}</button>
            ))}
          </div>
        )}
        {(uploads.length > 0 || uploading > 0) && (
          <div className="agent-photos">
            {uploads.map((u) => (
              <button key={u} className="agent-thumb" onClick={() => setUploads(uploads.filter((x) => x !== u))}
                aria-label={is3mf(u) ? `Remove ${modelName(u)}` : "Remove photo"}>
                {is3mf(u) ? <ModelChip name={u} /> : <img src={`${base}/uploads/${u}`} alt="" />}
              </button>
            ))}
            {uploading > 0 && <span className="muted" style={{ fontSize: 12 }}>Uploading…</span>}
          </div>
        )}
        <div className="composer">
          <label className="sr-only" htmlFor={`compose-${session.id}`}>Message Claude</label>
          <textarea id={`compose-${session.id}`} ref={input} rows={2} value={text}
            placeholder={session.running ? "Add a follow-up; it sends when Claude finishes" : placeholder}
            onChange={(e) => setText(e.target.value)}
            onPaste={allowUploads ? (e) => { const files = [...e.clipboardData.files]; if (files.length) { e.preventDefault(); upload(files); } } : undefined}
            // Enter sends, Shift+Enter starts a new line (not while an input method is composing)
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
          {allowUploads && <>
            <input ref={fileInput} type="file" accept="image/*,.svg,.3mf" multiple hidden onChange={(e) => { if (e.target.files) upload(e.target.files); e.target.value = ""; }} />
            <button className="ibtn" onClick={() => fileInput.current?.click()} aria-label="Add photos, SVGs or 3MF models" title="Add photos, SVG drawings or 3MF models">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" /><circle cx="9" cy="10" r="2" /><path d="m21 16-5-5-8 8" /></svg>
            </button>
          </>}
          {session.running && (
            <button className="ibtn filled" onClick={stop} aria-label="Stop Claude" title="Stop">
              <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor" /></svg>
            </button>
          )}
          {/* while Claude works, it shows once there's something to queue */}
          {(!session.running || text.trim() || uploads.length > 0) && (
            <button className="ibtn go" disabled={!text.trim() && !uploads.length} onClick={send}
              aria-label={session.running ? "Queue follow-up (↩)" : "Send (↩)"} title={session.running ? "Queue follow-up (↩)" : "Send (↩)"}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6" /></svg>
            </button>
          )}
        </div>
        {(session.turns > 0 || (onNewChat && session.transcript.length > 0) || session.cost >= 0.01) && (
          <div className="agent-meta">
            <button className="link-btn" disabled={session.running || session.turns === 0} onClick={() => call("undo")}
              title="Restore the files from before Claude's last change">Undo last change</button>
            {onNewChat && session.transcript.length > 0 && <button className="link-btn" disabled={session.running} onClick={onNewChat}>New chat</button>}
            <span className="spacer" />
            {session.cost >= 0.01 && <span className="faint mono" style={{ fontSize: 11 }} title="Claude usage for this chat">{money(session.cost)}</span>}
          </div>
        )}
      </div>
    </div>
  );
}
