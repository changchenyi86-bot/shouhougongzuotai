// 从旧系统的同事里选人：按组分开，空着表示不选
import { useEffect, useState } from "react";
import { fetchPeople, type PortalPerson } from "../api";

let cache: PortalPerson[] | null = null;
export function usePeople() {
  const [people, setPeople] = useState<PortalPerson[] | null>(cache);
  useEffect(() => {
    if (!cache)
      fetchPeople()
        .then((p) => setPeople((cache = p)))
        .catch(() => setPeople([]));
  }, []);
  return people;
}

export default function PersonSelect({
  value,
  onChange,
  empty = "不选",
  exclude,
  group,
  disabled,
}: {
  value: number;
  onChange: (id: number, name: string) => void;
  empty?: string;
  exclude?: number;
  /** 只列这个组的 */
  group?: string;
  disabled?: boolean;
}) {
  const people = usePeople();
  const list = (people ?? []).filter((p) => p.id !== exclude && (!group || p.org_group === group));
  const groups = [...new Set(list.map((p) => p.org_group || "未分组"))];
  // 已排的人不在名单里（比如停用了）也要显示出来
  const missing = value && people && !list.some((p) => p.id === value);
  return (
    <select
      value={value || ""}
      disabled={disabled || !people}
      onChange={(e) => {
        const id = Number(e.target.value) || 0;
        onChange(id, people?.find((p) => p.id === id)?.name ?? "");
      }}
    >
      <option value="">{people ? empty : "加载同事…"}</option>
      {missing && <option value={value}>（已不在名单里）</option>}
      {groups.map((g) => (
        <optgroup key={g} label={g}>
          {list
            .filter((p) => (p.org_group || "未分组") === g)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
        </optgroup>
      ))}
    </select>
  );
}
