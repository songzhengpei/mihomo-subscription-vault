// Never forward arbitrary exception properties or third-party error names.
export function errorKind(error: unknown) {
  try {
    if (error instanceof TypeError) return "TypeError";
    if (error instanceof RangeError) return "RangeError";
    if (error instanceof SyntaxError) return "SyntaxError";
    if (error instanceof Error) {
      switch (error.name) {
        case "AbortError":
          return "AbortError";
        case "TimeoutError":
          return "TimeoutError";
        case "StorageError":
          return "StorageError";
      }
    }
  } catch {
    // A thrown object can itself have throwing accessors.
  }
  return "UnknownError";
}
