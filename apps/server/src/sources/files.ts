import path from "node:path";

export function errorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error ? error.code : undefined;
}

export function shortError(error: unknown) {
  if (errorCode(error) === "EACCES" || errorCode(error) === "EPERM") {
    return "没有权限读取该来源目录或文件。";
  }
  if (errorCode(error) === "ENOENT") {
    return "来源目录或文件不存在。";
  }
  if (errorCode(error) === "ERR_SQLITE_ERROR" || errorCode(error) === "SQLITE_ERROR") {
    return "CSP 数据库无法读取，或数据库结构与已知版本不兼容。";
  }
  if (error instanceof Error && /^(CSP |SQLite 查询表)/.test(error.message)) return error.message;
  return "读取来源时发生未预期错误。";
}

export function isWithinRoot(root: string, candidate: string) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return (
    relative === "" ||
    (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))
  );
}
