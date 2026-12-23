import { describe, expect, it, vi } from "vitest";
import { workspaceScript } from "../src/ui/workspace-client.ts";
import { getAdminHtml } from "../src/ui/admin-html.ts";

function fixture() {
  // Run the same functions embedded in the admin page. Model the browser's
  // retargeted click separately from the endpoints of the pointer gesture.
  const listeners = new Map<string, (event: object) => void>();
  const panel = {
    classList: { contains: () => true },
    addEventListener: (type: string, handler: (event: object) => void) =>
      listeners.set(type, handler),
    querySelector: () => null,
  };
  const field = { matches: () => false };
  let hit: object = panel;
  const dismiss = vi.fn();
  const code = workspaceScript.slice(
    workspaceScript.indexOf("const modalSaves ="),
    workspaceScript.indexOf("function dismissModal("),
  );
  const bind = new Function(
    "document",
    "byId",
    "dismissModal",
    code +
      "return { reset: bindModalEvents(byId('test')), track: () => trackModalSave('test') };",
  );
  const { reset, track } = bind(
    { elementFromPoint: () => hit },
    () => panel,
    dismiss,
  );
  function fire(type: string, target: object = panel, pointerId = 1) {
    listeners.get(type)!({ target, pointerId, isPrimary: true, button: 0 });
  }
  return {
    panel,
    field,
    fire,
    dismiss,
    reset,
    track,
    hitField: () => {
      hit = field;
    },
  };
}

describe("shared modal handling", () => {
  it("retains a selection dragged onto or off the backdrop, but accepts a deliberate click", () => {
    const { fire, field, dismiss } = fixture();
    fire("pointerdown", field);
    fire("pointerup");
    fire("click");
    fire("pointerdown");
    fire("pointerup", field);
    fire("click");
    expect(dismiss).not.toHaveBeenCalled();
    fire("pointerdown");
    fire("pointerup");
    fire("click");
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  it("rejects cancelled gestures, mixed pointers and touch capture over the form", () => {
    const { fire, panel, dismiss, hitField, reset } = fixture();
    fire("pointerdown");
    fire("pointercancel");
    fire("pointerup");
    fire("click");
    fire("pointerdown");
    fire("pointerup", panel, 2);
    fire("click");
    fire("pointerdown");
    fire("pointerup");
    reset();
    fire("click");
    hitField();
    fire("pointerdown");
    fire("pointerup");
    fire("click");
    expect(dismiss).not.toHaveBeenCalled();
  });

  it("only lets a response close the unchanged draft it saved", () => {
    const { track, fire, field, reset } = fixture();
    const initial = track();
    expect(initial()).toBe(true);
    fire("change", field); // blur of text already submitted
    expect(initial()).toBe(true);
    fire("input", field);
    expect(initial()).toBe(false);
    const upload = track();
    fire("change", { matches: () => true });
    expect(upload()).toBe(false);
    const pending = track();
    reset(); // close and reopen the same item
    const newer = track();
    expect(pending()).toBe(false);
    expect(newer()).toBe(true);
  });
});

it("keeps WebDAV fields edited during a pending load or save", async () => {
  const html = getAdminHtml();
  const source = html.slice(
    html.indexOf("const webdavEdits ="),
    html.indexOf("async function testWebDAV"),
  );
  const fields = new Map<
    string,
    { id: string; value: string; classList: { remove: () => void } }
  >();
  function byId(id: string) {
    if (!fields.has(id))
      fields.set(id, { id, value: "", classList: { remove: vi.fn() } });
    return fields.get(id)!;
  }
  let edit: (event: { target: ReturnType<typeof byId> }) => void;
  const document = {
    getElementById: byId,
    querySelector: () => ({
      addEventListener: (_type: string, cb: typeof edit) => {
        edit = cb;
      },
    }),
  };
  const api = vi.fn().mockResolvedValue({
    ok: true,
    data: { url: "https://example.invalid/old", username: "example" },
  });
  const show = vi.fn();
  const { load, save } = new Function(
    "document",
    "byId",
    "api",
    "showStatus",
    "sessionGeneration",
    source + "return {load:loadWebDAVConfig, save:saveWebDAVConfig};",
  )(document, byId, api, show, 1);
  const loading = load();
  const url = byId("webdav-url");
  url.value = "https://example.invalid/new";
  edit!({ target: url });
  await loading;
  expect(url.value).toBe("https://example.invalid/new");
  expect(byId("webdav-username").value).toBe("example");
  const saving = save();
  const password = byId("webdav-password");
  password.value = "new draft";
  edit!({ target: password });
  await saving;
  expect(password.value).toBe("new draft");
  expect(show).not.toHaveBeenCalled();
  await save();
  expect(password.value).toBe("***");
});
