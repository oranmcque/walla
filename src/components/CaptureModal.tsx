import { useState, type DragEvent, type FormEvent } from 'react';
import { Upload, X } from 'lucide-react';
import type { NodeKind } from '../types';

interface CaptureModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (payload: { runHarvester: boolean; nodeId?: string; vaultFileId?: string }) => Promise<void>;
}

export function CaptureModal({ open, onClose, onCreated }: CaptureModalProps) {
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<NodeKind>('receipt');
  const [sourceUrl, setSourceUrl] = useState('');
  const [eventDate, setEventDate] = useState('');
  const [body, setBody] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [runHarvester, setRunHarvester] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  if (!open) return null;

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const f = e.dataTransfer.files?.[0];
    if (f) {
      setFile(f);
      if (!title.trim()) setTitle(f.name);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!title.trim() && !file) {
      setError('Enter a card title or attach a receipt file.');
      return;
    }

    setSubmitting(true);
    try {
      let vaultFileId: string | undefined;
      if (file) {
        const fd = new FormData();
        fd.append('file', file);
        const upRes = await fetch('/api/vault/upload', { method: 'POST', body: fd });
        const upData = await upRes.json();
        if (!upRes.ok) throw new Error(upData.error || 'Vault upload failed.');
        vaultFileId = upData.vaultFile.id;
      }

      const res = await fetch('/api/nodes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title.trim() || file?.name || 'Untitled Receipt',
          kind,
          source_url: sourceUrl.trim(),
          event_date: eventDate ? new Date(eventDate).toISOString() : '',
          body: body.trim(),
          summary: body.trim().slice(0, 220),
          vault_file_id: vaultFileId ?? null,
          status: 'confirmed',
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not create card.');

      setTitle('');
      setBody('');
      setSourceUrl('');
      setEventDate('');
      setFile(null);
      await onCreated({ runHarvester, nodeId: data.node.id, vaultFileId });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Capture failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="capture-modal-title"
    >
      <div className="w-full max-w-xl max-h-[90dvh] flex flex-col rounded-lg border border-slate-800 bg-[#10141A] card-shadow overflow-hidden">
        <div className="shrink-0 flex items-center justify-between px-4 sm:px-5 py-3 sm:py-4 border-b border-slate-800/80">
          <h2 id="capture-modal-title" className="font-display text-xl sm:text-2xl font-semibold tracking-wide text-slate-100">
            Capture Receipt
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800/60 transition-colors"
            aria-label="Close modal"
          >
            <X className="w-5 h-5 sm:w-4 sm:h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
          {error && (
            <div className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
              {error}
            </div>
          )}

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={handleDrop}
            className={`rounded-md border border-dashed px-4 py-4 text-center transition-colors ${
              dragOver
                ? 'border-amber-400 bg-amber-500/10'
                : 'border-slate-700 bg-[#0A0D12] hover:border-slate-600'
            }`}
          >
            <Upload className="w-5 h-5 mx-auto mb-1.5 text-slate-400" />
            <p className="text-xs text-slate-300">
              {file ? (
                <span>
                  Attached: <span className="text-amber-300 font-medium">{file.name}</span> ({(file.size / 1024).toFixed(1)} KB)
                </span>
              ) : (
                'Drop a PDF, screenshot, transcript, audio clip, or HTML archive into the_vault'
              )}
            </p>
            <label className="mt-2 inline-block cursor-pointer text-xs text-cyan-300 hover:text-cyan-200 underline underline-offset-4">
              Choose file
              <input
                type="file"
                className="sr-only"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) {
                    setFile(f);
                    if (!title.trim()) setTitle(f.name);
                  }
                }}
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-xs text-slate-400 mb-1">Title</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Harbor Authority Permit Addendum"
                className="w-full rounded-md border border-slate-700/80 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-cyan-400"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">Card Type</label>
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as NodeKind)}
                className="w-full rounded-md border border-slate-700/80 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-cyan-400"
              >
                <option value="receipt">Receipt</option>
                <option value="note">Note</option>
                <option value="person">Person</option>
                <option value="org">Org</option>
                <option value="event">Event</option>
                <option value="claim">Claim</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-slate-400 mb-1">Source URL</label>
              <input
                type="url"
                value={sourceUrl}
                onChange={(e) => setSourceUrl(e.target.value)}
                placeholder="https://..."
                className="w-full rounded-md border border-slate-700/80 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-cyan-400"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">Event / Filing Date</label>
              <input
                type="datetime-local"
                value={eventDate}
                onChange={(e) => setEventDate(e.target.value)}
                className="w-full rounded-md border border-slate-700/80 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-cyan-400"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs text-slate-400 mb-1">Text / Transcript / Notes</label>
            <textarea
              rows={4}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Paste raw article text, quotes, or transcript excerpts for instant FTS5 indexing and anomaly scoring..."
              className="w-full rounded-md border border-slate-700/80 bg-[#0A0D12] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-cyan-400 resize-y"
            />
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={runHarvester}
              onChange={(e) => setRunHarvester(e.target.checked)}
              className="accent-amber-500 rounded"
            />
            Run Harvester after saving to extract draft People, Orgs, Claims, and Receipts
          </label>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800/80">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-md text-xs font-medium text-slate-300 hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 rounded-md bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-xs font-semibold text-slate-950 transition-colors whitespace-nowrap shrink-0"
            >
              {submitting ? 'Saving...' : 'Save to Wall'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
