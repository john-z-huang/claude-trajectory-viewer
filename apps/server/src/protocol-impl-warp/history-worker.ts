import { createClaudeHistory } from "./index.ts";
import type { HistoryRequest } from "./types.ts";

const history = createClaudeHistory();

function dispatch({ method, args }: HistoryRequest) {
  switch (method) {
    case "list":
      return history.list(...args);
    case "findByCliSessionId":
      return history.findByCliSessionId(...args);
    case "detail":
      return history.detail(...args);
    case "agents":
      return history.agents(...args);
    case "workflows":
      return history.workflows(...args);
    case "page":
      return history.page(...args);
    default:
      throw new Error("未知的查询方法。");
  }
}

process.once("message", async (request: HistoryRequest) => {
  try {
    const result = await dispatch(request);
    process.send?.(result, () => process.disconnect());
  } catch {
    process.exitCode = 1;
    process.disconnect();
  }
});
