// prettier-ignore
export const ErrAuthFailed          = new Error(`Authorization Failed`);
// prettier-ignore
export const ErrBackendUnavailable  = new Error("Layout backend is not connected");
// prettier-ignore
export const ErrBackendCallFailed   = (cause: any) => new Error("Layout backend call failed", { cause: cause });
