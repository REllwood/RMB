/*
 * Drives the real desktop app through a first day's work: set up a business, add a customer, issue
 * an invoice, get paid, export the PDF, and find it all still there after a restart. The other tests
 * replace either the backend or the window; this is the only one with both, under the packaged app's
 * content policy.
 *
 * Linux only (it needs WebKitWebDriver and a display):
 *
 *   npx tauri build --debug --no-bundle
 *   xvfb-run -a dbus-run-session -- npm run test:app
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const APP = path.resolve(process.env.RMB_APP ?? "target/debug/rmb");
const PORT = 4455;
const TIMEOUT_MS = 20_000;
const data = mkdtempSync(path.join(tmpdir(), "rmb-smoke-"));

assert.ok(
  existsSync(APP),
  `${APP} doesn't exist; build it with: npx tauri build --debug --no-bundle`,
);

async function webdriver(method, url, body) {
  const response = await fetch(`http://127.0.0.1:${PORT}${url}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${method} ${url}: ${value?.message ?? response.status}`);
  return value;
}

async function until(what, attempt) {
  const deadline = Date.now() + TIMEOUT_MS;
  let last;
  while (Date.now() < deadline) {
    try {
      const result = await attempt();
      if (result) return result;
    } catch (error) {
      last = error; // Mid-render the element may be missing or stale; try again.
    }
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${what}${last ? ` (${last.message})` : ""}`);
}

/** One run of the app, with its data in this script's temporary folder. */
class App {
  static async open() {
    const app = new App();
    app.driver = spawn("WebKitWebDriver", [`--port=${PORT}`], {
      stdio: "ignore",
      env: {
        ...process.env,
        XDG_DATA_HOME: data,
        TAURI_WEBVIEW_AUTOMATION: "true",
        WEBKIT_DISABLE_COMPOSITING_MODE: "1",
      },
    });
    app.driver.on("error", (error) => {
      console.error(`WebKitWebDriver couldn't start: ${error.message}`);
      process.exit(1);
    });
    await until("WebKitWebDriver", () => webdriver("GET", "/status"));
    const { sessionId } = await webdriver("POST", "/session", {
      capabilities: { alwaysMatch: { "webkitgtk:browserOptions": { binary: APP, args: [] } } },
    });
    app.session = `/session/${sessionId}`;
    // Anything the content policy blocks is a packaged-app bug no other test can see.
    await app.run(`window.blocked = [];
      document.addEventListener("securitypolicyviolation", (e) =>
        window.blocked.push(e.violatedDirective + " " + e.blockedURI));`);
    await app.see("Dashboard");
    return app;
  }

  async close() {
    const exited = new Promise((resolve) => this.driver.once("exit", resolve));
    await webdriver("DELETE", this.session).catch(() => {});
    this.driver.kill();
    await exited;
  }

  run(script, ...args) {
    return webdriver("POST", `${this.session}/execute/sync`, { script, args });
  }

  /** Call a backend command from the page, as the UI does (for what sits behind a native dialog). */
  async invoke(command, args) {
    const result = await webdriver("POST", `${this.session}/execute/async`, {
      script: `const done = arguments[2];
        window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1])
          .then((ok) => done({ ok }), (error) => done({ error: String(error) }));`,
      args: [command, args],
    });
    assert.equal(result.error, undefined, `${command} failed`);
    return result.ok;
  }

  see(text) {
    return until(`"${text}" on screen`, () =>
      this.run("return document.body.innerText.includes(arguments[0])", text),
    );
  }

  async #element(xpath) {
    const found = await webdriver("POST", `${this.session}/element`, {
      using: "xpath",
      value: xpath,
    });
    return `${this.session}/element/${Object.values(found)[0]}`;
  }

  #click(xpath) {
    return until(xpath, async () => {
      await webdriver("POST", `${await this.#element(xpath)}/click`, {});
      return true;
    });
  }

  /** Press a button by its exact name: in the open dialog if there is one, else on the page. */
  async press(name) {
    const inDialog = await this.run("return document.querySelector('dialog[open]') !== null");
    const scope = inDialog ? "//dialog[@open]" : "";
    await this.#click(`(${scope}//button[normalize-space(.)="${name}" and not(@disabled)])[1]`);
  }

  open(section) {
    return this.#click(`//nav//button[normalize-space(.)="${section}"]`);
  }

  static #labelled(label) {
    return `//*[@id=//label[starts-with(normalize-space(.),"${label}")]/@for]`;
  }

  fill(label, text) {
    return until(`the ${label} field`, async () => {
      const field = await this.#element(App.#labelled(label));
      await webdriver("POST", `${field}/clear`, {});
      await webdriver("POST", `${field}/value`, { text });
      return true;
    });
  }

  choose(label, option) {
    return this.#click(`${App.#labelled(label)}//option[contains(normalize-space(.),"${option}")]`);
  }

  async screenshot(file) {
    writeFileSync(
      file,
      Buffer.from(await webdriver("GET", `${this.session}/screenshot`), "base64"),
    );
  }
}

let app;
async function step(name, work) {
  await work();
  console.log(`✓ ${name}`);
}

try {
  app = await App.open();

  await step("a country preset sets up tax and currency", async () => {
    await app.open("Settings");
    await app.fill("Business name", "Smoke Test Plumbing");
    await app.press("Save settings");
    await app.see("Settings saved.");
    await app.choose("Add a country preset", "Australia");
    await app.press("Add preset rates");
    await app.see("GST 10%");
    const settings = await app.invoke("get_settings", {});
    assert.equal(settings.currency, "AUD");
    assert.equal(settings.business_name, "Smoke Test Plumbing");
  });

  await step("a customer can be added and invoiced", async () => {
    await app.open("Customers");
    await app.press("Add customer");
    await app.fill("Name", "Acme Pty Ltd");
    await app.press("Save");
    await app.press("New invoice");
    await app.fill("Description", "Hot water system");
    await app.fill("Unit price", "1,850.00");
    await app.press("Save draft");
    await app.press("Issue invoice");
    await app.see("Issue this invoice?");
    await app.press("Issue invoice");
    await app.see("INV-0001");
  });

  await step("a payment settles it, with the right tax", async () => {
    await app.press("Record payment");
    await app.see("Amount");
    await app.press("Record payment");
    await app.see("Receipt PDF");
    const { invoice } = await app.invoke("get_invoice", { id: 1 });
    assert.equal(invoice.status, "paid");
    assert.equal(invoice.tax_minor, 18_500);
    assert.equal(invoice.total_minor, 203_500);
  });

  await step("the invoice exports as a PDF", async () => {
    const dest = path.join(data, "invoice.pdf");
    await app.invoke("export_invoice_pdf", { id: 1, dest });
    assert.equal(readFileSync(dest).subarray(0, 5).toString(), "%PDF-");
  });

  await step("nothing was blocked by the content policy", async () => {
    // Once its usual route to the backend has been refused the app quietly uses a slower one, and that
    // happens before this script can listen. So ask for that route again.
    await app.run('fetch("ipc://localhost/get_settings").catch(() => {})');
    await sleep(250);
    assert.deepEqual(await app.run("return window.blocked"), []);
  });

  await step("everything is still there after a restart", async () => {
    await app.close();
    app = await App.open();
    await app.open("Invoices");
    await app.see("INV-0001");
    await app.see("Acme Pty Ltd");
  });
} catch (error) {
  console.error(`\n✗ ${error.stack}`);
  process.exitCode = 1;
  mkdirSync("test-results", { recursive: true });
  await app?.screenshot("test-results/smoke-failure.png").catch(() => {});
} finally {
  await app?.close();
  rmSync(data, { recursive: true, force: true });
}
