// 值班页的弹窗和取数：弹窗照旧系统的样子（标题、说明、右上角关闭，底部按钮靠右；点空白处不关，免得填了一半丢掉）
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { X } from "lucide-react";

export type ModalSize = "sm" | "md" | "lg" | "xl" | "2xl" | "3xl" | "4xl" | "5xl" | "full";

export default function Modal({
  title,
  description,
  size = "md",
  busy = false,
  className = "",
  onClose,
  footer,
  aside,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  size?: ModalSize;
  busy?: boolean;
  className?: string;
  onClose: () => void;
  footer?: ReactNode;
  /** 标题栏右边、关闭按钮前面放的东西（比如「看演示」） */
  aside?: ReactNode;
  children: ReactNode;
}) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && !busy && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [busy, onClose]);
  return (
    <div className={`dialog-mask dt-mask ${size === "full" ? "full" : ""}`}>
      <div className={`dt-modal s-${size} ${className}`} role="dialog" aria-modal="true" aria-label={typeof title === "string" ? title : undefined}>
        <div className="dt-modal-head">
          <div className="dt-modal-title">
            <h3>{title}</h3>
            {description && <p>{description}</p>}
          </div>
          {aside}
          <button type="button" className="dt-modal-x" aria-label="关闭" disabled={busy} onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <div className="dt-modal-body">{children}</div>
        {footer && <div className="dt-modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

/** 取一份数据：换条件时重取，刷新时保留旧数据不闪；load 为 null 表示先不取 */
export function useLoad<T>(load: (() => Promise<T>) | null, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(Boolean(load));
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!load) {
      setLoading(false);
      return;
    }
    let stop = false;
    setLoading(true);
    load()
      .then((d) => {
        if (stop) return;
        setData(d);
        setError(null);
      })
      .catch((e: Error) => {
        if (stop) return;
        setData(null);
        setError(e.message || "加载失败");
      })
      .finally(() => !stop && setLoading(false));
    return () => {
      stop = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, n, Boolean(load)]);
  const retry = useCallback(() => setN((x) => x + 1), []);
  return { data, error, loading: loading && data === null, retry };
}

export function LoadError({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div role="alert" className="dt-alert">
      <span>{message}</span>
      <button type="button" className="tk-btn" onClick={retry}>
        重试
      </button>
    </div>
  );
}
