export function parseJsonText(sourceText: string, sourceName = "source.json") {
  try {
    return {
      data: JSON.parse(sourceText) as unknown,
      error: null,
      sourceName,
    };
  } catch (error) {
    return {
      data: null,
      error: error instanceof Error ? error.message : "Invalid JSON",
      sourceName,
    };
  }
}

export function normalizeTimestamp(value: unknown) {
  if (typeof value === "number" && Number.isFinite(new Date(value).getTime())) {
    return new Date(value).toISOString();
  }

  if (typeof value === "string" && value.trim()) {
    const normalized = new Date(value);
    if (!Number.isNaN(normalized.getTime())) {
      return normalized.toISOString();
    }
  }

  return null;
}
