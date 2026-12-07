import { useCallback, useEffect, useRef, useState } from "react";
import {
  agentLabel,
  clickScan,
  fetchSendAgents,
  openWecom,
  refreshScan,
  scanBlocking,
  scanImageUrl,
  type AgentScan,
  type SendAgent,
} from "./api";

const TITLE: Record<AgentScan["kind"], string> = {
  verify: "企业微信要扫码验证",
  login: "企业微信要扫码登录",
  screen: "企业微信没登录",
  not_running: "企业微信没有运行",
};

function clock(iso: string) {
  return new Date(iso).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function left(seconds: number) {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** 要扫码的一句话（发送号页、顶部提示用） */
export function scanShort(s: AgentScan) {
  return TITLE[s.kind];
}

/**
 * 发送电脑上的企业微信要扫码时，管理员在这里看二维码、用手机扫，不用跑到发送电脑前。
 * 画面每 2 秒看一次有没有换；扫完登录上了自动显示「可以发送了」。
 */
export default function ScanDialog({
  agentId,
  onClose,
  notify,
  canView = () => true,
}: {
  agentId: string;
  onClose: () => void;
  notify: (text: string) => void;
  /** 能不能看这台的二维码：管理员、这个号的手机持有人 */
  canView?: (a: SendAgent) => boolean;
}) {
  const [agent, setAgent] = useState<SendAgent | null>(null);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [clicked, setClicked] = useState<{ x: number; y: number } | null>(null);
  const wasBlocked = useRef(false);
  const img = useRef<HTMLImageElement>(null);

  const load = useCallback(() => {
    fetchSendAgents()
      .then((list) => {
        const found = list.find((a) => a.agent_id === agentId) ?? null;
        setAgent(found);
        setMissing(!found);
      })
      .catch(() => undefined);
  }, [agentId]);

  useEffect(() => {
    load();
    const timer = setInterval(load, 2000);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(timer);
      clearInterval(tick);
    };
  }, [load]);

  const allowed = !agent || canView(agent);
  const scan = allowed ? agent?.scan ?? null : null;
  const done = !!agent?.ready && !scan;
  if (scanBlocking(scan)) wasBlocked.current = true;

  // 扫完登录上了：说一声，过几秒自己关掉
  useEffect(() => {
    if (!done || !wasBlocked.current) return;
    const timer = setTimeout(onClose, 4000);
    return () => clearTimeout(timer);
  }, [done, onClose]);

  // 换了画面，上次点的位置标记去掉
  useEffect(() => setClicked(null), [scan?.seq]);

  const act = async (name: string, run: () => Promise<unknown>, ok: string) => {
    setBusy(name);
    try {
      await run();
      notify(ok);
      setTimeout(load, 1500);
    } catch (e) {
      notify(`${name}没成功：${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  const onImageClick = (e: React.MouseEvent<HTMLImageElement>) => {
    if (!scan || scan.kind !== "screen" || !img.current || busy) return;
    const rect = img.current.getBoundingClientRect();
    const x = Math.round(((e.clientX - rect.left) / rect.width) * scan.width);
    const y = Math.round(((e.clientY - rect.top) / rect.height) * scan.height);
    setClicked({ x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height });
    act("点按钮", () => clickScan(agentId, scan.seq, x, y), "已让发送电脑照着点，几秒后画面会更新");
  };

  const label = agent ? agentLabel(agent) : agentId;
  const account = agent?.account_name;
  const remaining = scan?.expires_at ? (new Date(scan.expires_at).getTime() - now) / 1000 : null;
  const age = scan ? (now - new Date(scan.captured_at).getTime()) / 1000 : 0;

  return (
    <div className="dialog-mask" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog scan-dialog" role="dialog" aria-label={`${label} 扫码`}>
        <h3>
          {label}
          {scan ? ` · ${TITLE[scan.kind]}` : done ? " · 可以发送了" : ""}
        </h3>

        {missing && <p className="muted">没有这台发送电脑。</p>}
        {!allowed && (
          <p className="note">
            二维码等于这个号的登录凭据，只有管理员{agent?.holder_name ? `和这个号的手机持有人「${agent.holder_name}」` : ""}能看。
          </p>
        )}
        {agent && !agent.online && <p className="note">这台发送电脑现在离线，发送程序连上工作台后才看得到画面。</p>}
        {allowed && agent?.online && !agent.can_scan && (
          <p className="note">这台电脑上的发送程序版本太旧（{agent.version ?? "未知"}），不会传扫码画面，请先更新到 0.9.0 以上。</p>
        )}

        {done && (
          <div className="scan-done">
            <b>✓</b>
            {wasBlocked.current ? "已经登录上了，这台电脑可以发送了。" : "企业微信登录着，现在不用扫码。"}
          </div>
        )}

        {allowed && agent?.online && agent.can_scan && !scan && !done && (
          <p className="muted">企业微信现在没有要扫码的画面：{agent.detail || "企业微信未就绪"}</p>
        )}

        {scan && (scan.kind === "verify" || scan.kind === "login") && (
          <ol className="scan-steps">
            <li>
              拿{account ? <>登录「<b>{account}</b>」的</> : "这个号的"}手机，打开企业微信，点右上角「＋」→「扫一扫」，对准下面的二维码。
            </li>
            <li>在手机上点确认。扫完这里会自动变成「可以发送了」。</li>
          </ol>
        )}
        {scan?.kind === "screen" && (
          <p className="scan-tip">
            发送电脑上的企业微信现在是下面这个画面，没认出二维码。<b>点图上的按钮</b>，发送电脑会照着点一下（比如「进入企业微信」「重新登录」「确定」），几秒后画面更新。
            <span className="warn-text">不要点「退出登录」。</span>
          </p>
        )}
        {scan?.kind === "not_running" && (
          <p className="scan-tip">
            {scan.note}。点「打开企业微信」，发送电脑会像双击桌面图标一样打开它，出二维码后这里会显示出来。
          </p>
        )}

        {remaining !== null && (
          <p className={`scan-count ${remaining < 60 ? "warn-text" : ""}`}>
            {remaining > 0 ? (
              <>
                还剩 <b>{left(remaining)}</b>，过了企业微信会自动退出登录；退出后发送程序会自动重新打开，出新的二维码。
              </>
            ) : (
              <>倒计时到了，企业微信会自动退出登录，发送程序会自动重新打开、出新的二维码，等几秒。</>
            )}
          </p>
        )}

        {scan?.has_image && (
          <div className={`scan-shot ${scan.kind === "screen" ? "clickable" : ""}`}>
            <img
              ref={img}
              src={scanImageUrl(agentId, scan.seq)}
              alt="发送电脑上企业微信的画面"
              width={scan.width}
              height={scan.height}
              onClick={onImageClick}
              draggable={false}
            />
            {clicked && <i className="scan-dot" style={{ left: `${clicked.x * 100}%`, top: `${clicked.y * 100}%` }} />}
          </div>
        )}

        {scan && (
          <p className="muted scan-meta">
            {scan.has_image ? `画面截于 ${clock(scan.captured_at)}` : `${clock(scan.captured_at)} 报的`}
            {age > 45 && <span className="warn-text">（发送电脑 {Math.round(age)} 秒没传新画面了，可能断网或发送程序关了）</span>}
            {scan.note && scan.note !== TITLE[scan.kind] && <> · {scan.note}</>}
          </p>
        )}

        <div className="dialog-actions">
          {allowed && agent?.online && agent.can_scan && (
            <>
              {(!scan || scan.kind === "not_running" || scan.kind === "screen") && !done && (
                <button disabled={!!busy} onClick={() => act("打开企业微信", () => openWecom(agentId), "已让发送电脑打开企业微信")}>
                  打开企业微信
                </button>
              )}
              {!done && (
                <button
                  disabled={!!busy}
                  title="企业微信没开就打开它；画面上有「刷新」就点；不然重新截一张"
                  onClick={() => act("刷新二维码", () => refreshScan(agentId), "已让发送电脑刷新二维码，几秒后画面会更新")}
                >
                  {busy === "刷新二维码" ? "刷新中…" : "刷新二维码"}
                </button>
              )}
            </>
          )}
          <button className="primary" onClick={onClose}>
            {done ? "好的" : "关闭"}
          </button>
        </div>
      </div>
    </div>
  );
}
