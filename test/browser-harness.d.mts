import type { Browser, BrowserContextOptions, LaunchOptions, Page } from "playwright";
export declare const chromium: {
  launch(options?: LaunchOptions): Promise<
    Pick<Browser, "newContext" | "newPage" | "close"> & {
      newRoutedPage(options?: BrowserContextOptions): Promise<{ page: Page; close(): Promise<void> }>;
    }
  >;
};
export function componentDocument(
  page: Page,
  origin: string,
  options: { headers?: Record<string, string>; html?: string; owner?: string; dispose?: (page: Page) => Promise<void> },
): Promise<void>;

export function fixtureServer(
  options?: { root?: string },
  capability?: unknown,
): Promise<{ origin: string; close(): Promise<void> }>;

export function settles<T>(check: () => T | Promise<T>, budgetMs?: number): Promise<T>;

export declare const WAIT_MS: number;

export function pausedClock(page: Page, time: number | Date): Promise<void>;
