export function formatDateTime(value: unknown) {
  if (!value || (typeof value !== "string" && typeof value !== "number")) {
    return "N/A";
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "N/A";
  }

  return new Intl.DateTimeFormat("zh-CN", {
    dateStyle: "medium",
    timeStyle: "medium",
  }).format(date);
}

export function formatCompactDateTime(value: unknown) {
  if (!value || (typeof value !== "string" && typeof value !== "number")) {
    return "未找到时间";
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "未找到时间";
  }

  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export function formatCount(value: number | null | undefined) {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "N/A";
  }

  return new Intl.NumberFormat("zh-CN").format(value);
}
