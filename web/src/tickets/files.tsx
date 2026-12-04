// 工单里的截图和文件：点按钮选、拖进来、Ctrl/⌘+V 直接粘贴截图都能加
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { attachmentUrl, uploadAttachment } from "../api";
import { clipboardFiles } from "../clipboard";
import { sizeProblem } from "../fileLimits";
import { useImageViewer } from "../ImageViewer";
import type { TicketAttachment } from "./api";

/** 截图粘贴进来都叫 image.png，按时间改个好认的名字 */
function named(f: File): File {
  if (!/^image\.(png|jpe?g|gif|webp)$/i.test(f.name)) return f;
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  const ext = f.name.split(".").pop();
  return new File([f], `截图-${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${ext}`, {
    type: f.type,
  });
}

/** 上传一批文件；recognize：后台先识别截图里的文字，AI 整理工单时用 */
export function useTicketUpload(notify: (t: string) => void, recognize: boolean) {
  const [uploading, setUploading] = useState(0);
  const upload = async (files: File[], each?: (a: TicketAttachment) => void): Promise<TicketAttachment[]> => {
    const done: TicketAttachment[] = [];
    setUploading((n) => n + files.length);
    for (const raw of files) {
      const f = named(raw);
      const tooBig = sizeProblem(f.name, f);
      if (tooBig) {
        notify(tooBig.full);
        setUploading((n) => n - 1);
        continue;
      }
      try {
        const att = await uploadAttachment(f, recognize);
        const item = { id: att.id, file_name: att.filename, mime: att.mime, size: att.size };
        done.push(item);
        each?.(item);
      } catch (e) {
        notify(`${f.name} 上传失败：${(e as Error).message}`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
    return done;
  };
  return { uploading, upload };
}

/**
 * 页面上任何地方按 Ctrl/⌘+V 粘贴截图或复制的文件（文字照常粘贴）。
 * outsideDialogs：开着弹窗时不管（详情页上又打开了新建工单之类的弹窗，截图归弹窗）
 */
export function usePasteFiles(enabled: boolean, onFiles: (files: File[]) => void, outsideDialogs = false) {
  const ref = useRef(onFiles);
  ref.current = onFiles;
  useEffect(() => {
    if (!enabled) return;
    const onPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented || (outsideDialogs && document.querySelector('[role="dialog"]'))) return;
      const list = clipboardFiles(e.clipboardData);
      if (!list.length) return;
      e.preventDefault();
      ref.current(list);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [enabled, outsideDialogs]);
}

/** 拖文件进来的处理；拖到这块区域外不会让浏览器直接打开文件、把填了一半的内容丢掉 */
export function useDropFiles(onFiles: (files: File[]) => void) {
  const [over, setOver] = useState(false);
  const has = (e: DragEvent) => Array.from(e.dataTransfer.types).includes("Files");
  return {
    over,
    handlers: {
      onDragOver: (e: DragEvent) => {
        if (!has(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setOver(true);
      },
      onDragLeave: (e: DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      },
      onDrop: (e: DragEvent) => {
        if (!has(e)) return;
        e.preventDefault();
        setOver(false);
        if (e.dataTransfer.files.length) onFiles(Array.from(e.dataTransfer.files));
      },
    },
  };
}

/** 截图、文件小卡片，加号按钮选文件 */
export function FileChips({
  files,
  uploading,
  onPick,
  canRemove,
  onRemove,
  addLabel = "添加截图或文件",
  hint,
}: {
  files: TicketAttachment[];
  uploading: number;
  onPick?: (files: File[]) => void;
  canRemove?: (id: string) => boolean;
  onRemove?: (id: string) => void;
  addLabel?: string;
  hint?: ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  // 图片点开在当前页面的浮窗里看（可以左右切换），文件照旧下载
  const viewImage = useImageViewer();
  const images = files.filter((a) => a.mime.startsWith("image/")).map((a) => ({ id: a.id, filename: a.file_name }));
  const view = (a: TicketAttachment) => viewImage({ id: a.id, filename: a.file_name }, images);
  return (
    <div className="tk-files">
      {files.map((a) => (
        <span key={a.id} className="chip tk-file" title={a.file_name}>
          {a.mime.startsWith("image/") ? (
            <button type="button" className="tk-file-thumb" title="点击查看大图" onClick={() => view(a)}>
              <img src={attachmentUrl(a.id)} alt="" />
            </button>
          ) : (
            <span className="tk-file-ext">{(a.file_name.split(".").pop() || "文件").slice(0, 4)}</span>
          )}
          {a.mime.startsWith("image/") ? (
            <button type="button" className="link tk-file-name" onClick={() => view(a)}>
              {a.file_name}
            </button>
          ) : (
            <a className="tk-file-name" href={attachmentUrl(a.id, true)}>
              {a.file_name}
            </a>
          )}
          {onRemove && (!canRemove || canRemove(a.id)) && (
            <button type="button" className="link" title="去掉这个" onClick={() => onRemove(a.id)}>
              ×
            </button>
          )}
        </span>
      ))}
      {onPick && (
        <>
          <button type="button" className="tk-btn tk-file-add" disabled={uploading > 0} onClick={() => input.current?.click()}>
            {uploading > 0 ? `上传中（${uploading}）…` : `＋ ${addLabel}`}
          </button>
          <input
            ref={input}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const list = Array.from(e.target.files ?? []);
              e.target.value = "";
              if (list.length) onPick(list);
            }}
          />
        </>
      )}
      {hint && <span className="muted tk-file-hint">{hint}</span>}
    </div>
  );
}

export const PASTE_HINT = `可以直接 ${/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl"}+V 粘贴截图，或把文件拖进来`;
