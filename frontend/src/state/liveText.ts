export interface IntermediateReply {
  callId: string;
  text: string;
}

export interface LiveTextState {
  text: string;
  intermediate?: IntermediateReply[];
  suppressed: boolean;
  resynced: boolean;
}

export const emptyLiveText: LiveTextState = { text: "", suppressed: false, resynced: false };

export function reduceLiveText(
  state: LiveTextState,
  action: "delta" | "tool-start" | "resync" | "new-run" | "settled",
  value = "",
): LiveTextState {
  if (action === "resync") return { text: "", suppressed: true, resynced: true };
  if (action === "new-run" || action === "settled") return emptyLiveText;
  if (state.suppressed) return state;
  if (action === "tool-start") {
    // 一次模型响应可并发调用多个工具。只在首个调用处分段。
    if (!value || !state.text || state.intermediate?.some((item) => item.callId === value))
      return state;
    return {
      ...state,
      text: "",
      intermediate: [...(state.intermediate ?? []), { callId: value, text: state.text }],
    };
  }
  return { ...state, text: state.text + value };
}
