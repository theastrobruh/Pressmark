import { useEffect, useState } from 'react';
import JSZip from 'jszip';
import {
  ShieldCheck,
  ShieldAlert,
  Download,
  Loader2,
  Trash2,
  FileImage,
  Archive,
  RefreshCw,
} from 'lucide-react';
import { MediaItem } from '../types/studio';
import {
  inspectMetadata,
  stripMetadataLossless,
  MetadataInspection,
} from '../utils/metadataScrubber';

interface MetadataWorkspaceProps {
  items: MediaItem[];
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function MetadataWorkspace({ items }: MetadataWorkspaceProps) {
  const [inspections, setInspections] = useState<Record<string, MetadataInspection>>({});
  const [scanning, setScanning] = useState(false);
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [isZipping, setIsZipping] = useState(false);
  const [cleanedIds, setCleanedIds] = useState<Record<string, number>>({});

  const scanAll = async () => {
    if (items.length === 0) return;
    setScanning(true);
    const next: Record<string, MetadataInspection> = {};
    for (const item of items) {
      try {
        let blob: Blob | undefined = item.file;
        if (!blob && item.url) {
          const res = await fetch(item.url);
          blob = await res.blob();
        }
        if (blob) {
          next[item.id] = await inspectMetadata(blob);
        }
      } catch {
        // Ignore unreadable items
      }
    }
    setInspections(next);
    setScanning(false);
  };

  useEffect(() => {
    scanAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);

  const handleStripSingle = async (item: MediaItem) => {
    setProcessingId(item.id);
    try {
      let blob: Blob | undefined = item.file;
      if (!blob && item.url) {
        const res = await fetch(item.url);
        blob = await res.blob();
      }
      if (!blob) return;

      const result = await stripMetadataLossless(blob, item.mimeType);
      const extMatch = item.name.match(/(\.[^.]+)$/);
      const base = extMatch ? item.name.slice(0, -extMatch[1].length) : item.name;
      const ext = extMatch ? extMatch[1] : '';
      triggerDownload(result.blob, `${base}_clean${ext}`);

      setCleanedIds((prev) => ({ ...prev, [item.id]: result.removedBytes }));
    } finally {
      setProcessingId(null);
    }
  };

  const handleStripAllZip = async () => {
    if (items.length === 0) return;
    setIsZipping(true);
    try {
      const zip = new JSZip();
      const cleanedMap: Record<string, number> = {};

      for (const item of items) {
        let blob: Blob | undefined = item.file;
        if (!blob && item.url) {
          const res = await fetch(item.url);
          blob = await res.blob();
        }
        if (!blob) continue;
        const result = await stripMetadataLossless(blob, item.mimeType);
        zip.file(item.name, result.blob);
        cleanedMap[item.id] = result.removedBytes;
      }

      const zipBlob = await zip.generateAsync({ type: 'blob' });
      triggerDownload(zipBlob, `pressmark-clean-metadata-${items.length}.zip`);
      setCleanedIds((prev) => ({ ...prev, ...cleanedMap }));
    } finally {
      setIsZipping(false);
    }
  };

  const totalWithMetadata = items.filter((it) => inspections[it.id]?.hasMetadata).length;
  const totalMetadataBytes = items.reduce(
    (acc, it) => acc + (inspections[it.id]?.metadataBytes ?? 0),
    0
  );

  return (
    <div className="flex-1 overflow-y-auto bg-[#0B0D11] p-4 sm:p-6 lg:p-8">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-[#12151C] border border-white/[0.08] rounded-2xl p-5">
          <div>
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                <ShieldCheck className="w-5 h-5" />
              </div>
              <div>
                <h1 className="text-lg font-semibold text-white tracking-tight">
                  Metadata Scrubber (Lossless)
                </h1>
                <p className="text-xs text-slate-400">
                  Inspect and strip EXIF, GPS, XMP, IPTC, and PNG text chunks without re-encoding.
                </p>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={scanAll}
              disabled={scanning || items.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium bg-white/[0.05] hover:bg-white/[0.09] text-slate-200 border border-white/[0.08] transition-colors disabled:opacity-40"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
              Rescan
            </button>
            <button
              type="button"
              onClick={handleStripAllZip}
              disabled={isZipping || items.length === 0}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-emerald-500 hover:bg-emerald-400 text-slate-950 transition-colors disabled:opacity-40"
            >
              {isZipping ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Archive className="w-3.5 h-3.5" />
              )}
              Strip All &amp; Download ZIP
            </button>
          </div>
        </div>

        {/* Summary Stats */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="bg-[#12151C] border border-white/[0.08] rounded-xl p-4">
            <div className="text-[11px] uppercase tracking-wider text-slate-400 font-medium">
              Queue Items
            </div>
            <div className="text-2xl font-bold text-white mt-1">{items.length}</div>
          </div>
          <div className="bg-[#12151C] border border-white/[0.08] rounded-xl p-4">
            <div className="text-[11px] uppercase tracking-wider text-slate-400 font-medium">
              Files with Metadata
            </div>
            <div className="text-2xl font-bold text-amber-400 mt-1">{totalWithMetadata}</div>
          </div>
          <div className="bg-[#12151C] border border-white/[0.08] rounded-xl p-4">
            <div className="text-[11px] uppercase tracking-wider text-slate-400 font-medium">
              Recoverable Metadata
            </div>
            <div className="text-2xl font-bold text-emerald-400 mt-1">
              {formatBytes(totalMetadataBytes)}
            </div>
          </div>
        </div>

        {/* Items List */}
        {items.length === 0 ? (
          <div className="bg-[#12151C] border border-white/[0.08] rounded-2xl p-10 text-center text-slate-400 text-sm">
            No media items in queue. Add images in the sidebar to inspect and strip metadata.
          </div>
        ) : (
          <div className="space-y-3">
            {items.map((item) => {
              const info = inspections[item.id];
              const cleanedBytes = cleanedIds[item.id];
              const isBusy = processingId === item.id;

              return (
                <div
                  key={item.id}
                  className="bg-[#12151C] border border-white/[0.08] rounded-xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-4"
                >
                  <div className="flex items-start gap-3.5 min-w-0">
                    <div className="w-12 h-12 rounded-lg bg-black/40 border border-white/[0.08] overflow-hidden shrink-0 flex items-center justify-center">
                      {item.url ? (
                        <img
                          src={item.url}
                          alt={item.name}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <FileImage className="w-5 h-5 text-slate-500" />
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-medium text-white truncate max-w-[260px]">
                          {item.name}
                        </span>
                        <span className="text-[11px] font-mono text-slate-400">
                          {formatBytes(item.sizeBytes)}
                        </span>

                        {info ? (
                          info.hasMetadata ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                              <ShieldAlert className="w-3 h-3" />
                              {info.categories.join(', ')} ({formatBytes(info.metadataBytes)})
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                              <ShieldCheck className="w-3 h-3" />
                              Clean
                            </span>
                          )
                        ) : (
                          <span className="text-[11px] text-slate-500">Scanning…</span>
                        )}

                        {cleanedBytes !== undefined && (
                          <span className="text-[11px] text-emerald-400 font-medium">
                            Downloaded ({formatBytes(cleanedBytes)} stripped)
                          </span>
                        )}
                      </div>

                      {info && info.fields.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {info.fields.map((f, idx) => (
                            <span
                              key={`${f.label}-${idx}`}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/[0.04] border border-white/[0.06] text-[11px] text-slate-300"
                            >
                              <span className="text-slate-500">{f.label}:</span>
                              <span className="truncate max-w-[180px]">{f.value}</span>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 self-end md:self-center">
                    <button
                      type="button"
                      onClick={() => handleStripSingle(item)}
                      disabled={isBusy}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white/[0.06] hover:bg-white/[0.12] text-white border border-white/[0.08] transition-colors disabled:opacity-40"
                    >
                      {isBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : info?.hasMetadata ? (
                        <Trash2 className="w-3.5 h-3.5 text-amber-400" />
                      ) : (
                        <Download className="w-3.5 h-3.5 text-emerald-400" />
                      )}
                      {info?.hasMetadata ? 'Strip & Download' : 'Download Clean'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
