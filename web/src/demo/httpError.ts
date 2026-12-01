/** 接口返回非 200（比如要同事确认改用别组的号、提 EP 时查到相似单据） */
export class MockHttpError {
  constructor(
    readonly status: number,
    readonly detail: unknown,
  ) {}
}
