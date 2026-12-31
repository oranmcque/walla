import { useState, type DragEvent } from 'react';
import { HardDrive, Sparkles, Trash2, Upload } from 'lucide-react';
import type { VaultFile } from '../types';
import { VaultPreview } from './VaultPreview';

interface VaultViewProps {
  files: VaultFile[];
  vaultDir: string;
  onUploadFile: (file: File, opts: { spawnCard?: boolean }) => Promise<void>;
  onDeleteFile: (id: string) => Promise<void>;
  onRunHarvester: (vaultFileId: string) => Promise<void>;
  busyAgent: string | null;
}

export function VaultView({
  files,
  vaultDir,
  onUploadFile,
  onDeleteFile,
  onRunHarvester,
  busyAgent,
}: VaultViewProps) {
  const [selectedId, setSelectedId] = useState<string | null>(files[0]?.id ?? null);
  const [dragOver, setDragOver] = useState(false);

  const selected = files.find((f) => f.id === selectedId) ?? files[0] ?? null;

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const f = e.dataTransfer.files?.[0];
    if (f) void onUploadFile(f, { spawnCard: true });
  };

  return (
    <div className="h-full w-full flex flex-col lg:flex-row overflow-y-auto lg:overflow-hidden bg-[#090B0E]">
      {/* Left list & uploader */}
      <div className="w-full lg:w-[440px] shrink-0 lg:h-full border-b lg:border-b-0 lg:border-r border-slate-800/80 flex flex-col lg:overflow-hidden">
        <div className="p-3.5 sm:p-5 border-b border-slate-800/80 space-y-3">
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-wide text-slate-100">
              the_vault Archive
            </h1>
            <p className="text-xs font-mono-tabular text-slate-400 flex items-center gap-1.5 mt-0.5 truncate">
              <HardDrive className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span className="truncate">{vaultDir}</span>
            </p>
          </div>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={handleDrop}
            className={`rounded-md border border-dashed p-4 text-center transition-colors ${
              dragOver ? 'border-amber-400 bg-amber-500/10' : 'border-slate-700 bg-[#0D1117]'
            }`}
          >
            <Upload className="w-5 h-5 mx-auto mb-1.5 text-slate-400" />
            <p className="text-xs text-slate-300">
              Drop receipts, PDFs, screenshots, transcripts, or HTML to archive &amp; hash
            </p>
            <label className="mt-2 inline-block cursor-pointer text-xs text-cyan-300 hover:text-cyan-200 underline underline-offset-4">
              Select file
              <input
                type="file"
                className="sr-only"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void onUploadFile(f, { spawnCard: true });
                }}
              />
            </label>
          </div>
        </div>

        <div className="max-h-[42dvh] lg:max-h-none lg:flex-1 overflow-y-auto divide-y divide-slate-800/70">
          {files.length === 0 ? (
            <div className="p-6 text-xs text-slate-500">No files archived in the_vault yet.</div>
          ) : (
            files.map((f) => {
              const active = selected?.id === f.id;
              const hashDiff = Boolean(f.prev_sha256_hash && f.prev_sha256_hash !== f.sha256_hash);
              return (
                <div
                  key={f.id}
                  onClick={() => setSelectedId(f.id)}
                  className={`px-5 py-3.5 cursor-pointer transition-colors space-y-1 ${
                    active ? 'bg-[#141A23]' : 'hover:bg-[#10141B]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-sm font-medium text-slate-100 truncate">
                      {f.original_name}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void onDeleteFile(f.id);
                      }}
                      className="p-1 text-slate-500 hover:text-red-400 shrink-0"
                      aria-label={`Delete ${f.original_name}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="text-[11px] font-mono-tabular text-slate-400">
                    {(f.size_bytes / 1024).toFixed(1)} KB · v{f.version_count} · {f.sha256_hash.slice(0, 14)}
                    {hashDiff && <span className="text-red-400"> · SHA diff</span>}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Right inline preview */}
      <div className="flex-1 lg:h-full lg:overflow-y-auto p-3.5 sm:p-6">
        {selected ? (
          <div className="max-w-4xl space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-800/80">
              <div className="space-y-1">
                <div className="text-xs font-mono-tabular text-slate-400">
                  {selected.mime_type} · {(selected.size_bytes / 1024).toFixed(1)} KB · version {selected.version_count}
                </div>
                <h2 className="font-display text-2xl font-semibold tracking-wide text-slate-100">
                  {selected.original_name}
                </h2>
                <div className="text-[11px] font-mono-tabular text-slate-500 break-all">
                  SHA-256: {selected.sha256_hash}
                </div>
                {selected.prev_sha256_hash && selected.prev_sha256_hash !== selected.sha256_hash && (
                  <div className="text-[11px] font-mono-tabular text-red-400 break-all">
                    Previous: {selected.prev_sha256_hash}
                  </div>
                )}
              </div>

              <button
                type="button"
                disabled={busyAgent !== null}
                onClick={() => void onRunHarvester(selected.id)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-xs font-semibold text-slate-950 whitespace-nowrap shrink-0"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {busyAgent === 'harvester' ? 'Harvesting...' : 'Run Harvester on File'}
              </button>
            </div>

            <VaultPreview file={selected} />
          </div>
        ) : (
          <div className="h-full flex items-center justify-center text-sm text-slate-500">
            Select a receipt file from the_vault to inspect inline.
          </div>
        )}
      </div>
    </div>
  );
}
