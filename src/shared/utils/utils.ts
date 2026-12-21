export function delay(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export function randomInt(min: number, max: number) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
}

/**
 * Formats an error for logging. Some libraries (e.g. modbus-serial) reject with plain
 * objects that are not Error instances, which would otherwise be logged as '[object Object]'.
 */
export function formatError(err: unknown): string {
    if (typeof err !== 'object' || err === null) {
        return typeof err === 'string' ? err : (JSON.stringify(err) ?? 'undefined');
    }
    const { name, message, errno } = err as Record<string, unknown>;
    const text = (value: unknown): string | null =>
        typeof value === 'string' && value !== ''
            ? value
            : typeof value === 'number'
              ? value.toString()
              : null;

    let result = [text(name), text(message)].filter((part) => part !== null).join(': ');
    const errnoText = text(errno);
    if (errnoText && errnoText !== text(message)) {
        result = result ? `${result} (${errnoText})` : errnoText;
    }
    if (result) {
        return result;
    }
    try {
        return JSON.stringify(err);
    } catch {
        return Object.prototype.toString.call(err);
    }
}
