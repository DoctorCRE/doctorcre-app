import { JSDOM } from "jsdom";

type HtmlElement = Element & {
  setInnerContent(content: string, options?: { html?: boolean }): void;
};

export class FixtureHtmlRewriter {
  handlers = new Map<string, { element(node: HtmlElement): void }>();
  on(selector: string, handler: { element(node: HtmlElement): void }) {
    this.handlers.set(selector, handler);
    return this;
  }
  transform(response: Response) {
    const handlers = this.handlers;
    return new Response(
      new ReadableStream({
        async start(stream) {
          const html = await response.text();
          if (!/<html[\s>]/i.test(html)) {
            stream.enqueue(new TextEncoder().encode(html));
            stream.close();
            return;
          }
          const dom = new JSDOM(html);
          try {
            for (const [selector, handler] of handlers) {
              dom.window.document.querySelectorAll(selector).forEach((element) => {
                handler.element(
                  Object.assign(element, {
                    setInnerContent(content: string, options?: { html?: boolean }) {
                      if (options?.html) element.innerHTML = content;
                      else element.textContent = content;
                    },
                  }),
                );
              });
            }
            stream.enqueue(new TextEncoder().encode(dom.serialize()));
            stream.close();
          } finally {
            dom.window.close();
          }
        },
      }),
      response,
    );
  }
}
