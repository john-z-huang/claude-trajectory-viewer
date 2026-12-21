import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Check, Copy, X, MessageSquareText } from "lucide-react";

export function useMedia(query: string) {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const list = matchMedia(query);
    const sync = () => setMatches(list.matches);
    sync();
    list.addEventListener("change", sync);
    return () => list.removeEventListener("change", sync);
  }, [query]);
  return matches;
}

export function Mark() {
  return (
    <svg aria-hidden="true" className="mark" viewBox="0 0 24 24" fill="currentColor">
      {Array.from({ length: 12 }, (_, i) => (
        <path key={i} transform={"rotate(" + i * 30 + " 12 12)"} d="M11 13 10.4 2.5 13 1 12.9 13Z" />
      ))}
    </svg>
  );
}

export function IconButton({
  label,
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <button type="button" title={label} aria-label={label} className={"icon " + className} {...props} />;
}

export function CopyButton({ text, label = "复制内容" }: { text: string; label?: string }) {
  const [state, setState] = useState("");
  useEffect(() => {
    if (!state) return;
    const timer = setTimeout(() => setState(""), 1600);
    return () => clearTimeout(timer);
  }, [state]);
  return (
    <IconButton
      label={state || label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setState("已复制");
        } catch {
          setState("复制失败");
        }
      }}
    >
      {state === "已复制" ? <Check /> : state ? <X /> : <Copy />}
    </IconButton>
  );
}

export function Modal({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const current = dialog.current!;
    current.showModal();
    return () => current.close();
  }, []);
  return (
    <dialog
      aria-label={title}
      ref={dialog}
      onCancel={close}
      onClick={(e) => {
        if (e.target === dialog.current) close();
      }}
    >
      <div className="modal-inner">{children}</div>
    </dialog>
  );
}

export function Notice({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="notice" role="status">
      <MessageSquareText />
      <strong>{title}</strong>
      {children}
    </div>
  );
}

export function shortTime(value: string | number | null) {
  if (!value) return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const elapsed = Math.round((Date.now() - date.getTime()) / 60000);
  if (elapsed < 1) return "刚刚";
  if (elapsed < 60) return elapsed + "分";
  if (elapsed < 1440) return Math.floor(elapsed / 60) + "时";
  if (elapsed < 10080) return Math.floor(elapsed / 1440) + "天";
  return date.getMonth() + 1 + "/" + date.getDate();
}
