import { useEffect, useState } from 'react';
import { Download, FileAudio, FileText } from 'lucide-react';
import type { VaultFile } from '../types';

interface VaultPreviewProps {
  file: VaultFile;
  compact?: boolean;
}

export function VaultPreview({ file, compact = false }: VaultPreviewProps) {
  const [textContent, setTextContent] = useState<string | null>(
    file.extracted_text ? file.extracted_text : null
  );
  const streamUrl = `/api/vault/${encodeURIComponent(file.id)}/stream`;
  const mime = (file.mime_type || '').toLowerCase();
  const name = (file.original_name || '').toLowerCase();

  const isImage = mime.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/.test(name);
  const isPdf = mime === 'application/pdf' || name.endsWith('.pdf');
  const isAudio = mime.startsWith('audio/') || /\.(mp3|wav|m4a|ogg)$/.test(name);
  const isTextLike =
    mime.startsWith('text/') ||
    /\.(txt|md|csv|json|log|html|htm)$/.test(name);

  useEffect(() => {
    setTextContent(file.extracted_text || null);
    if (!isTextLike || file.extracted_text) return;
    let active = true;
    fetch(streamUrl)
      .then((r) => (r.ok ? r.text() : ''))
      .then((txt) => {
        if (active) setTextContent(txt.slice(0, 12000));
      })
      .catch(() => {
        // Ignore fetch failure
      });
    return () => {
      active = false;
    };
  }, [file.id, file.extracted_text, isTextLike, streamUrl]);

  const heightClass = compact ? 'h-48' : 'h-80';

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
        <span className="truncate font-medium text-slate-200">{file.original_name}</span>
        <a
          href={streamUrl}
          download={file.original_name}
          className="inline-flex items-center gap-1 text-cyan-300 hover:text-cyan-200 whitespace-nowrap shrink-0 transition-colors"
        >
          <Download className="w-3.5 h-3.5" />
          Download
        </a>
      </div>

      {isImage && (
        <div className={`w-full ${heightClass} rounded-md overflow-hidden bg-[#0A0D12] border border-slate-800/80 flex items-center justify-center`}>
          <img
            src={streamUrl}
            alt={file.original_name}
            referrerPolicy="no-referrer"
            className="w-full h-full object-contain"
          />
        </div>
      )}

      {isPdf && (
        <iframe
          src={streamUrl}
          title={file.original_name}
          className={`w-full ${heightClass} rounded-md border border-slate-800/80 bg-[#0A0D12]`}
        />
      )}

      {isAudio && (
        <div className="rounded-md border border-slate-800/80 bg-[#0A0D12] p-4 flex flex-col gap-2">
          <div className="flex items-center gap-2 text-xs text-slate-300">
            <FileAudio className="w-4 h-4 text-amber-400" />
            <span>Audio evidence stream</span>
          </div>
          <audio controls src={streamUrl} className="w-full" />
        </div>
      )}

      {isTextLike && !isImage && !isPdf && !isAudio && (
        <pre
          className={`w-full ${heightClass} overflow-auto rounded-md border border-slate-800/80 bg-[#080A0D] p-3 text-xs leading-relaxed text-slate-300 font-mono-tabular whitespace-pre-wrap`}
        >
          {textContent || 'Loading archived receipt content...'}
        </pre>
      )}

      {!isImage && !isPdf && !isAudio && !isTextLike && (
        <div className="rounded-md border border-slate-800/80 bg-[#0A0D12] p-4 flex items-center gap-3 text-xs text-slate-400">
          <FileText className="w-5 h-5 text-slate-500 shrink-0" />
          <span>Stored in the_vault ({(file.size_bytes / 1024).toFixed(1)} KB). Download to inspect binary file.</span>
        </div>
      )}
    </div>
  );
}
