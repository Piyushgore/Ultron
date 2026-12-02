"use client";

import hljs from "highlight.js";
import { Check, Copy } from "lucide-react";
import { useMemo, useState } from "react";

export function CodeBlock(props: { code: string; language?: string }) {
  const [copied, setCopied] = useState(false);

  const highlighted = useMemo(() => {
    const lang = props.language?.trim().toLowerCase();
    if (lang && hljs.getLanguage(lang)) {
      return hljs.highlight(props.code, { language: lang }).value;
    }
    return hljs.highlightAuto(props.code).value;
  }, [props.code, props.language]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(props.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      return;
    }
  };

  return (
    <div className="my-2.5 overflow-hidden rounded-xl border border-[#00e5ff]/25 bg-[#05060b] shadow-[0_0_18px_rgba(0,0,0,0.65)]">
      <div className="flex items-center justify-between border-b border-white/10 bg-[#0b0d16] px-3.5 py-1.5 text-[11px] font-mono">
        <span className="uppercase tracking-wider text-[#00e5ff]">
          {props.language || "code"}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="flex items-center gap-1 text-zinc-400 hover:text-white cursor-pointer"
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5 text-emerald-400" />
              <span className="text-emerald-400">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-3.5 text-xs leading-relaxed font-mono">
        <code
          className="hljs"
          dangerouslySetInnerHTML={{ __html: highlighted }}
        />
      </pre>
    </div>
  );
}
