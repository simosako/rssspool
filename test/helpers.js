import { createServer } from "node:http";
import { Readable, Writable } from "node:stream";

export function createCapture() {
  let text = "";
  const stream = new Writable({
    write(chunk, _, callback) {
      text += chunk.toString();
      callback();
    },
  });
  return { stream, text: () => text };
}

export function createTtyInput(lines) {
  return Object.assign(Readable.from(lines), { isTTY: true });
}

export function createTtyPair(answers) {
  const stdin = createTtyInput(answers.map((line) => `${line}\n`));
  let out = "";
  const stdout = Object.assign(
    new Writable({
      write(chunk, _, callback) {
        out += chunk.toString();
        callback();
      },
    }),
    { isTTY: true }
  );
  return { stdin, stdout, text: () => out };
}

export const listedPaths = (html) => [...html.matchAll(/<li><a href="([^"]+)"/g)].map((match) => match[1]);

export async function startTestServer(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address();
  return { server, port, origin: `http://127.0.0.1:${port}` };
}
