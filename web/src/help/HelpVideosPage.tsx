// 「操作演示」页：工作台各个流程的演示视频，登录了就能看，不用再靠人转发。
// 左边放视频（能拖进度、全屏、调倍速、按步骤跳），右边是全部视频；管理员能上传、改说明和分步、换视频、排序、删除。
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Link2, Pencil, Plus } from "lucide-react";
import { copyText } from "../CopyButton";
import Modal from "../portal/duty/Modal";
import {
  chaptersText,
  clock,
  deleteHelpVideo,
  editHelpVideo,
  fetchHelpVideos,
  forgetHelpVideos,
  orderHelpVideos,
  parseChapters,
  shareUrl,
  spoken,
  TOPIC_LABEL,
  uploadHelpVideo,
  type HelpTopic,
  type HelpVideo,
} from "./api";
import VideoPlayer, { Poster } from "./VideoPlayer";
import "../tickets/tickets.css";
import "../portal/duty/duty.css";
import "./help.css";

/** 地址里的 #help/<编号>：同事转来的链接直接打开那一段 */
const idFromHash = (): number | null => {
  const m = location.hash.match(/^#help\/(\d+)/);
  return m ? Number(m[1]) : null;
};

const day = (iso: string) => new Date(iso).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });

export default function HelpVideosPage({ admin, notify }: { admin: boolean; notify: (text: string) => void }) {
  const [list, setList] = useState<HelpVideo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<number | null>(idFromHash);
  const [editing, setEditing] = useState<HelpVideo | "new" | null>(null);

  const load = useCallback(() => {
    fetchHelpVideos()
      .then((l) => {
        setList(l);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  // 浏览器后退前进、别处点进来的 #help/<编号>
  useEffect(() => {
    const sync = () => {
      const id = idFromHash();
      if (id) setPicked(id);
    };
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  const current = list?.find((v) => v.id === picked) ?? list?.[0] ?? null;

  const pick = (v: HelpVideo) => {
    setPicked(v.id);
    history.replaceState(null, "", `#help/${v.id}`);
  };

  const changed = (next: HelpVideo[]) => {
    setList(next);
    forgetHelpVideos();
  };

  const move = async (v: HelpVideo, step: -1 | 1) => {
    if (!list) return;
    const ids = list.map((x) => x.id);
    const i = ids.indexOf(v.id);
    const j = i + step;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    try {
      changed(await orderHelpVideos(ids));
    } catch (e) {
      notify(`没排成：${(e as Error).message}`);
    }
  };

  const copyLink = async (v: HelpVideo) => {
    notify((await copyText(shareUrl(v.id))) ? "链接已复制，发给同事点开就是这段视频（要登录工作台）" : "复制失败，请从浏览器地址栏复制");
  };

  if (error && !list) {
    return (
      <div className="hv-page">
        <div role="alert" className="dt-alert">
          <span>操作演示没加载出来：{error}</span>
          <button type="button" className="tk-btn" onClick={load}>
            重试
          </button>
        </div>
      </div>
    );
  }
  if (!list) return <div className="hv-page muted">加载中…</div>;

  return (
    <div className="hv-page">
      <div className="hv-top">
        <p>工作台常用流程的演示视频，不会用、忘了怎么做都可以来这里看。在「全部视频」里换一段，点「分步」直接跳到那一步。</p>
        {admin && (
          <button type="button" className="tk-btn primary" onClick={() => setEditing("new")}>
            <Plus size={14} />
            上传视频
          </button>
        )}
      </div>

      {list.length === 0 ? (
        <div className="hv-empty">
          <b>还没有操作演示视频</b>
          <span>{admin ? "点右上角「上传视频」，传 mp4 就行；可以写上分步，同事能按步骤跳着看。" : "管理员上传后会出现在这里。"}</span>
        </div>
      ) : (
        <div className="hv-layout">
          {current && (
            <section className="hv-main">
              <VideoPlayer
                video={current}
                info={
                  <div className="hv-meta">
                    <div className="hv-meta-head">
                      <h3>{current.title}</h3>
                      <div className="hv-meta-tools">
                        <button type="button" className="tk-btn" onClick={() => copyLink(current)} title="复制这段视频的链接，发给同事">
                          <Link2 size={14} />
                          复制链接
                        </button>
                        {admin && (
                          <button type="button" className="tk-btn" onClick={() => setEditing(current)}>
                            <Pencil size={14} />
                            编辑
                          </button>
                        )}
                      </div>
                    </div>
                    <small>
                      {current.duration ? `${spoken(current.duration)} · ` : ""}
                      {current.chapters.length ? `${current.chapters.length} 段分步 · ` : ""}
                      {current.updated_by ? `${current.updated_by} ` : ""}
                      {day(current.updated_at)} 更新
                      {current.topic && ` · ${TOPIC_LABEL[current.topic]}里也能点开看`}
                    </small>
                    {current.description && <p>{current.description}</p>}
                  </div>
                }
              />
            </section>
          )}

          <aside className="hv-list" aria-label="全部视频">
            <h4>全部视频 · {list.length}</h4>
            <ul>
              {list.map((v, i) => (
                <li key={v.id} className={v.id === current?.id ? "on" : ""}>
                  <button type="button" className="hv-item" onClick={() => pick(v)} aria-current={v.id === current?.id}>
                    <span className="hv-thumb">
                      <Poster video={v} />
                      {v.duration ? <span className="hv-dur">{clock(v.duration)}</span> : null}
                    </span>
                    <span className="hv-item-text">
                      <b>{v.title}</b>
                      {v.description && <span>{v.description}</span>}
                    </span>
                  </button>
                  {admin && list.length > 1 && (
                    <span className="hv-order">
                      <button type="button" title="往上挪" disabled={i === 0} onClick={() => move(v, -1)}>
                        <ArrowUp size={13} />
                      </button>
                      <button type="button" title="往下挪" disabled={i === list.length - 1} onClick={() => move(v, 1)}>
                        <ArrowDown size={13} />
                      </button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </aside>
        </div>
      )}

      {editing && (
        <VideoDialog
          video={editing === "new" ? null : editing}
          notify={notify}
          onClose={() => setEditing(null)}
          onSaved={(v) => {
            setEditing(null);
            changed(list.some((x) => x.id === v.id) ? list.map((x) => (x.id === v.id ? v : x)) : [...list, v]);
            pick(v);
            load(); // 入口一处只放一段：别的视频可能让出了入口
          }}
          onDeleted={(id) => {
            setEditing(null);
            changed(list.filter((x) => x.id !== id));
            if (picked === id) {
              setPicked(null);
              history.replaceState(null, "", "#help");
            }
          }}
        />
      )}
    </div>
  );
}

/** 管理员：上传一段新视频，或改标题、说明、入口、分步、换成重录的视频、删除 */
function VideoDialog({
  video,
  notify,
  onClose,
  onSaved,
  onDeleted,
}: {
  video: HelpVideo | null;
  notify: (text: string) => void;
  onClose: () => void;
  onSaved: (v: HelpVideo) => void;
  onDeleted: (id: number) => void;
}) {
  const [title, setTitle] = useState(video?.title ?? "");
  const [description, setDescription] = useState(video?.description ?? "");
  const [topic, setTopic] = useState<HelpTopic | "">(video?.topic ?? "");
  const [chapters, setChapters] = useState(video ? chaptersText(video.chapters) : "");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sure, setSure] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const save = async () => {
    let parsed;
    try {
      parsed = parseChapters(chapters);
    } catch (e) {
      return setError((e as Error).message);
    }
    if (!video && !file) return setError("先选一个视频文件（mp4）");
    if (!title.trim() && !file) return setError("标题不能空着");
    const fields = { title: title.trim() || (file?.name.replace(/\.[^.]+$/, "") ?? ""), description, topic, chapters: parsed };
    setBusy(true);
    setError("");
    try {
      let saved: HelpVideo;
      if (!video) saved = await uploadHelpVideo(file!, fields);
      else {
        saved = await editHelpVideo(video.id, fields);
        if (file) saved = await uploadHelpVideo(file, null, video.id);
      }
      notify(video ? (file ? "已换成新视频" : "已保存") : "已上传，同事刷新页面就能看到");
      onSaved(saved);
    } catch (e) {
      setError(`没保存成功：${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!video) return;
    if (!sure) {
      setSure(true);
      return;
    }
    setBusy(true);
    try {
      await deleteHelpVideo(video.id);
      notify(`已删除「${video.title}」`);
      onDeleted(video.id);
    } catch (e) {
      setError(`没删掉：${(e as Error).message}`);
      setBusy(false);
    }
  };

  return (
    <Modal
      title={video ? "编辑操作演示" : "上传操作演示"}
      description="同事登录工作台就能看；视频存在工作台服务器上，链接转到外面打不开。"
      size="2xl"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          {video && (
            <button type="button" className={`tk-btn pt-danger hv-del ${sure ? "sure" : ""}`} disabled={busy} onClick={remove} onBlur={() => setSure(false)}>
              {sure ? "再点一次就删掉" : "删除这段视频"}
            </button>
          )}
          <button type="button" className="tk-btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button type="button" className="tk-btn primary" disabled={busy} onClick={save}>
            {busy ? (file ? "上传中，视频大要等一会儿…" : "保存中…") : video ? "保存" : "上传"}
          </button>
        </>
      }
    >
      <div className="dt-form">
        {error && (
          <p role="alert" className="dt-err">
            {error}
          </p>
        )}
        <div className="dt-field">
          <span>{video ? "视频文件" : "视频文件 *"}</span>
          <div className="hv-file">
            <button type="button" className="tk-btn" disabled={busy} onClick={() => fileRef.current?.click()}>
              {video ? "换成重录的视频" : "选择视频"}
            </button>
            <span>
              {file
                ? `${file.name}（${(file.size / 1024 / 1024).toFixed(1)}MB）`
                : video
                  ? `现在是 ${video.filename}（${(video.size / 1024 / 1024).toFixed(1)}MB，${spoken(video.duration)}）`
                  : "mp4（H.264 编码），最大 100MB"}
            </span>
            <input
              ref={fileRef}
              type="file"
              accept="video/mp4,.mp4"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0] ?? null;
                setFile(f);
                if (f && !title.trim()) setTitle(f.name.replace(/\.[^.]+$/, ""));
                e.target.value = "";
              }}
            />
          </div>
        </div>
        <label className="dt-field">
          <span>标题 *</span>
          <input value={title} maxLength={100} placeholder="比如：提交升级：从会话到升级完成" onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="dt-field">
          <span>什么时候看</span>
          <textarea rows={2} value={description} placeholder="一两句话：什么情况下看这段、讲了哪些步骤" onChange={(e) => setDescription(e.target.value)} />
        </label>
        <label className="dt-field">
          <span>在哪里放「看演示」入口</span>
          <select value={topic} onChange={(e) => setTopic(e.target.value as HelpTopic | "")}>
            <option value="">只在操作演示页</option>
            {(Object.keys(TOPIC_LABEL) as HelpTopic[]).map((t) => (
              <option key={t} value={t}>
                {TOPIC_LABEL[t]}标题旁也放
              </option>
            ))}
          </select>
          <small className="dt-sub">一个弹窗只放一段：选了别的视频已经占着的位置，那段会让出来。</small>
        </label>
        <label className="dt-field">
          <span>分步（可不填）</span>
          <textarea
            rows={7}
            value={chapters}
            spellCheck={false}
            className="hv-chapters-input"
            placeholder={"一行一步：分:秒 标题\n0:00 开头：流程一览\n0:10 第 1 步 技术支持在会话里提交升级\n1:10 第 2 步 BI 运维审批并排期"}
            onChange={(e) => setChapters(e.target.value)}
          />
          <small className="dt-sub">同事点哪一步就跳到哪一步。时间看播放条上的就行。</small>
        </label>
      </div>
    </Modal>
  );
}
