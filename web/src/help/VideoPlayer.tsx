// 演示视频播放器：浏览器自带的播放条（拖进度、全屏、音量），加上倍速和「分步」——点哪一步跳到哪一步，正在放的那步标出来。
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Play } from "lucide-react";
import { chapterAt, clock, type HelpVideo } from "./api";

const SPEEDS = [1, 1.25, 1.5, 2];
const SPEED_KEY = "help-video-speed";

function loadSpeed(): number {
  try {
    const v = Number(localStorage.getItem(SPEED_KEY));
    return SPEEDS.includes(v) ? v : 1;
  } catch {
    return 1;
  }
}

/** 封面：取不到图（老视频、演示环境）时画一张和视频标题页一样的卡片 */
export function Poster({ video, className = "" }: { video: HelpVideo; className?: string }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [video.poster_url]);
  return video.poster_url && !broken ? (
    <img className={`hv-poster ${className}`} src={video.poster_url} alt="" loading="lazy" onError={() => setBroken(true)} />
  ) : (
    <div className={`hv-poster hv-poster-card ${className}`} aria-hidden>
      <small>售后工作台 · 操作演示</small>
      <b>{video.title}</b>
    </div>
  );
}

export default function VideoPlayer({
  video,
  autoPlay = false,
  stacked = false,
  info,
}: {
  video: HelpVideo;
  autoPlay?: boolean;
  /** 视频下面、分步上面放的东西（页面里的标题和说明） */
  info?: ReactNode;
  /** 分步排在视频下面（弹窗里）；否则也在下面，但按两列铺开 */
  stacked?: boolean;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [time, setTime] = useState(0);
  const [speed, setSpeed] = useState(loadSpeed);
  const [started, setStarted] = useState(autoPlay);
  const [error, setError] = useState(false);

  // 换了一段视频：从头开始、回到封面
  useEffect(() => {
    setTime(0);
    setError(false);
    setStarted(autoPlay);
  }, [video.id, video.video_url, autoPlay]);

  useEffect(() => {
    if (ref.current) ref.current.playbackRate = speed;
    try {
      localStorage.setItem(SPEED_KEY, String(speed));
    } catch {
      /* 浏览器禁用存储时忽略 */
    }
  }, [speed, started]);

  const jump = (at: number) => {
    setStarted(true);
    // 刚从封面切到视频时元素还没挂上，等下一帧
    requestAnimationFrame(() => {
      const v = ref.current;
      if (!v) return;
      v.currentTime = at;
      v.playbackRate = speed;
      v.play().catch(() => {});
    });
  };

  const current = chapterAt(video.chapters, time);

  return (
    <div className={`hv-player ${stacked ? "stacked" : ""}`}>
      <div className="hv-screen">
        {started ? (
          <video
            key={video.video_url}
            ref={ref}
            src={video.video_url}
            poster={video.poster_url ?? undefined}
            controls
            autoPlay
            playsInline
            preload="metadata"
            onLoadedMetadata={(e) => (e.currentTarget.playbackRate = speed)}
            onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
            onError={() => setError(true)}
          />
        ) : (
          <button type="button" className="hv-cover" onClick={() => jump(0)} aria-label={`播放「${video.title}」`}>
            <Poster video={video} />
            <span className="hv-play">
              <Play size={18} fill="currentColor" />
              播放{video.duration ? <small>{clock(video.duration)}</small> : null}
            </span>
          </button>
        )}
        {error && <div className="hv-error">视频没加载出来，刷新页面再试；还不行就找管理员看看文件在不在</div>}
      </div>
      {info}
      <div className="hv-bar">
        {stacked
          ? started && current >= 0 && <span className="hv-now">正在放：{video.chapters[current].title}</span>
          : video.chapters.length > 0 && <h4 className="hv-steps-title">分步 · 点哪步跳到哪步</h4>}
        <div className="hv-speed" role="radiogroup" aria-label="播放速度">
          {SPEEDS.map((s) => (
            <button key={s} type="button" role="radio" aria-checked={speed === s} className={speed === s ? "on" : ""} onClick={() => setSpeed(s)}>
              {s === 1 ? "正常" : `${s}×`}
            </button>
          ))}
        </div>
      </div>
      {video.chapters.length > 0 && (
        <ol className="hv-chapters" aria-label="分步">
          {video.chapters.map((c, i) => (
            <li key={`${c.at}-${i}`}>
              <button type="button" className={started && i === current ? "on" : ""} onClick={() => jump(c.at)}>
                <time>{clock(c.at)}</time>
                <span>{c.title}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
