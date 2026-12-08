// 旧运维门户还没连上、对不上账号时，整页给一句看得懂的说明；并行期间可以先去旧系统操作
export const OLD_PORTAL = "https://portal.bigdata.163yun.com";

interface Props {
  /** 这一页叫什么，如「售后任务」 */
  what: string;
  /** 旧系统里对应的页面 */
  oldPath?: string;
  error: string | null;
  onRetry: () => void;
}

export default function PortalGate({ what, oldPath = "", error, onRetry }: Props) {
  if (!error)
    return (
      <div className="pt-gate">
        <div className="tk-loading">
          <span className="spinner" />
          正在连接旧运维门户…
        </div>
      </div>
    );
  return (
    <div className="pt-gate">
      <div className="pt-gate-card">
        <h3>{what}暂时打不开</h3>
        <p>{error}</p>
        <p className="muted">{what}的数据在旧运维门户里。这里打不开时，可以先到旧系统操作，两边是同一份数据。</p>
        <div className="pt-gate-actions">
          <button className="tk-btn primary" onClick={onRetry}>
            重试
          </button>
          <a className="tk-btn" href={OLD_PORTAL + oldPath} target="_blank" rel="noreferrer">
            去旧系统
          </a>
        </div>
      </div>
    </div>
  );
}
