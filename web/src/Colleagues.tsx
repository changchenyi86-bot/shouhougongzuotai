import { useCallback, useEffect, useState } from "react";
import {
  CHANNEL_LABEL,
  addColleague,
  fetchColleagueCandidates,
  fetchColleagues,
  markNotColleague,
  removeColleague,
  type ColleagueAccount,
  type ColleagueCandidate,
} from "./api";

/** 企业微信以外的渠道标一下（飞书里同事用的别的企业的飞书号） */
const ChannelTag = ({ channel }: { channel: keyof typeof CHANNEL_LABEL }) =>
  channel === "wecom" ? null : <span className={`tag ${channel}`}>{CHANNEL_LABEL[channel]}</span>;

const shortId = (id: string) => `${id.slice(0, 6)}…${id.slice(-4)}`;
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" }) : "");
const keyOf = (a: { channel: string; sender_id: string }) => `${a.channel}:${a.sender_id}`;

/** 怎么认成同事的：自动认出的写依据，人工标的写谁标的 */
const howAdded = (a: ColleagueAccount) =>
  a.source === "auto" ? (
    <>
      <span className="tag auto-mate">自动</span> {a.reason}
    </>
  ) : (
    <span className="muted">{a.added_by ?? ""} 标的</span>
  );

/** 团队设置 · 同事的个人微信：有的同事用个人微信在客户群里说话，渠道分不出来会当成客户。名单上的按我方处理。 */
export default function Colleagues({ notify }: { notify: (text: string) => void }) {
  const [list, setList] = useState<ColleagueAccount[]>([]);
  const [cands, setCands] = useState<ColleagueCandidate[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    Promise.all([fetchColleagues(), fetchColleagueCandidates()])
      .then(([a, b]) => {
        setList(a);
        setCands(b);
      })
      .catch((e: Error) => notify(`加载失败：${(e as Error).message}`));
  }, [notify]);

  useEffect(() => {
    load();
  }, [load]);

  const act = async (a: { channel: ColleagueAccount["channel"]; sender_id: string; name: string }, fn: () => Promise<string>) => {
    setBusy(keyOf(a));
    try {
      notify(await fn());
      load();
    } catch (e) {
      notify(`没改成：${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  const markMate = (a: { channel: ColleagueAccount["channel"]; sender_id: string; name: string }) =>
    act(a, async () => {
      const out = await addColleague(a.channel, a.sender_id, a.name);
      return out.closed ? `已标成同事，以前把他当成客户生成的 ${out.closed} 条建议已收起` : "已标成同事";
    });
  const markCustomer = (a: { channel: ColleagueAccount["channel"]; sender_id: string; name: string }) =>
    act(a, async () => {
      await markNotColleague(a.channel, a.sender_id, a.name);
      return "已记下不是同事，之后按客户处理";
    });
  const undo = (a: ColleagueAccount) =>
    act(a, async () => {
      await removeColleague(a.channel, a.sender_id);
      return "已撤销，之后照常自动判断";
    });

  const mates = list.filter((a) => a.is_colleague);
  const customers = list.filter((a) => !a.is_colleague);

  return (
    <>
      <div className="card">
        <div className="card-head">
          <div>
            <h3>按同事处理的外部账号 {mates.length} 个</h3>
            <p className="sub">
              有的同事用个人微信（飞书群里是别的企业的飞书号）在客户群里说话，渠道分不出来，会被当成客户。这里的账号按我方处理：不给他们的话生成 AI 建议，他们发的回复算作「已回」。名字里带「网易」「数帆」的、在 5 家以上客户的群里说过话的会自动认出来；会话页里管理员点名字旁的「@微信」也能标。
            </p>
          </div>
        </div>
        <div className="table-wrap">
          <table className="t">
            <thead>
              <tr>
                <th>群里的名字</th>
                <th>怎么认的</th>
                <th>时间</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {mates.map((a) => (
                <tr key={keyOf(a)}>
                  <td>
                    {a.name || <span className="muted">没有名字</span>} <ChannelTag channel={a.channel} />
                    <div className="muted">{shortId(a.sender_id)}</div>
                  </td>
                  <td>{howAdded(a)}</td>
                  <td className="muted">{day(a.created_at)}</td>
                  <td className="row-actions">
                    <button disabled={busy === keyOf(a)} onClick={() => markCustomer(a)} title="认错了：之后按客户处理，自动识别也不再算他">
                      不是同事
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {mates.length === 0 && <p className="empty pad">还没有。从下面的候选里加，或者等同事在群里说话后再来看</p>}
      </div>

      <div className="card">
        <div className="card-head">
          <div>
            <h3>可能是同事的 {cands.length} 个</h3>
            <p className="sub">名字里带「技术支持」等字样，或者在 3 个以上客户群里说过话、还不够自动认出的外部账号。确认是同事再加；是客户就点「不是」，之后不再列出。</p>
          </div>
        </div>
        <div className="table-wrap">
          <table className="t">
            <thead>
              <tr>
                <th>群里的名字</th>
                <th>为什么列出</th>
                <th>说过话</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {cands.map((c) => (
                <tr key={keyOf(c)}>
                  <td>
                    {c.name || <span className="muted">没有名字</span>} <ChannelTag channel={c.channel} />
                    <div className="muted">{shortId(c.sender_id)}</div>
                  </td>
                  <td>{c.reason}</td>
                  <td className="muted">
                    {c.groups} 个群{c.customers && c.customers !== c.groups ? `（${c.customers} 家客户）` : ""} · {c.messages} 条 · 最近 {day(c.last_at)}
                  </td>
                  <td className="row-actions">
                    <button className="primary" disabled={busy === keyOf(c)} onClick={() => markMate(c)}>是同事，加入</button>
                    <button disabled={busy === keyOf(c)} onClick={() => markCustomer(c)}>不是</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {cands.length === 0 && <p className="empty pad">没有候选了</p>}
      </div>

      {customers.length > 0 && (
        <div className="card">
          <div className="card-head">
            <div>
              <h3>认定不是同事的 {customers.length} 个</h3>
              <p className="sub">管理员认定是客户的外部账号，按客户处理，自动识别不再算他们。撤销后回到自动判断。</p>
            </div>
          </div>
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>群里的名字</th>
                  <th>谁认定的</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {customers.map((a) => (
                  <tr key={keyOf(a)}>
                    <td>
                      {a.name || <span className="muted">没有名字</span>} <ChannelTag channel={a.channel} />
                      <div className="muted">{shortId(a.sender_id)}</div>
                    </td>
                    <td className="muted">{a.added_by ?? ""} {day(a.created_at)}</td>
                    <td className="row-actions">
                      <button disabled={busy === keyOf(a)} onClick={() => undo(a)}>撤销</button>
                      <button disabled={busy === keyOf(a)} onClick={() => markMate(a)}>其实是同事</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}
