// 弹窗标题旁的「看演示」：正在提升级、提工单时点开浮窗看操作演示，填了一半的单子不受影响。
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ExternalLink, PlayCircle, X } from "lucide-react";
import { clock, helpVideosCached, type HelpTopic, type HelpVideo } from "./api";
import VideoPlayer from "./VideoPlayer";
import "./help.css";

export function VideoPopup({ video, onClose }: { video: HelpVideo; onClose: () => void }) {
  // 按 Esc 只关这个浮窗，不连带关掉下面正在填的弹窗（那些弹窗也听 Esc）
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [onClose]);

  return (
    <div className="hv-pop-mask" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="hv-pop" role="dialog" aria-modal="true" aria-label={`操作演示：${video.title}`}>
        <div className="hv-pop-head">
          <div>
            <h3>{video.title}</h3>
            {video.description && <p>{video.description}</p>}
          </div>
          <a className="hv-pop-open" href={`#help/${video.id}`} target="_blank" rel="noreferrer" title="在新标签页的「操作演示」里看，这里填的不受影响">
            <ExternalLink size={14} />
            新标签页看
          </a>
          <button type="button" className="hv-pop-x" aria-label="关闭" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <div className="hv-pop-body">
          <VideoPlayer video={video} autoPlay stacked />
        </div>
      </div>
    </div>
  );
}

/** 有放在这个弹窗的演示视频才显示 */
export default function HelpVideoLink({ topic, className = "" }: { topic: HelpTopic; className?: string }) {
  const [video, setVideo] = useState<HelpVideo | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let stop = false;
    helpVideosCached()
      .then((list) => !stop && setVideo(list.find((v) => v.topic === topic) ?? null))
      .catch(() => {});
    return () => {
      stop = true;
    };
  }, [topic]);

  if (!video) return null;
  return (
    <>
      <button
        type="button"
        className={`hv-link ${className}`}
        title={`不会填？看「${video.title}」的操作演示，浮窗播放，填了一半的不会丢`}
        onClick={() => setOpen(true)}
      >
        <PlayCircle size={14} />
        看演示{video.duration ? <small>{clock(video.duration)}</small> : null}
      </button>
      {open && createPortal(<VideoPopup video={video} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}
