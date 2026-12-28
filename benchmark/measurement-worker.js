import { DurableObject } from "cloudflare:workers";
import { measurement } from "./metrics.js";

export class Measurement extends DurableObject {
  async run() {
    const start = performance.now();
    const sql = this.ctx.storage.sql;
    let rowsRead = 0;
    let rowsWritten = 0;
    const execute = (query, ...bindings) => {
      const cursor = sql.exec(query, ...bindings);
      const rows = cursor.toArray();
      rowsRead += cursor.rowsRead;
      rowsWritten += cursor.rowsWritten;
      return rows;
    };

    execute("CREATE TABLE IF NOT EXISTS measurements (id INTEGER PRIMARY KEY, value TEXT NOT NULL)");
    execute("INSERT OR REPLACE INTO measurements (id, value) VALUES (?, ?)", 1, "synthetic");
    const rows = execute("SELECT value FROM measurements WHERE id = ?", 1);
    await this.env.MEASUREMENT_BUCKET.put("measurement/value.txt", rows[0].value);
    const object = await this.env.MEASUREMENT_BUCKET.get("measurement/value.txt");
    const value = object ? await object.text() : null;

    return {
      value,
      metrics: measurement({
        environment: { runtime: "workerd", location: "local", storage: "local SQLite and R2" },
        input: { rows: 1, bytes: 9 },
        unit: "sqlite-write-read-and-r2-put-get",
        elapsedMs: performance.now() - start,
        sqliteRowsRead: rowsRead,
        sqliteRowsWritten: rowsWritten,
        r2Operations: { get: 1, put: 1, delete: 0 },
      }),
    };
  }
}

export default {
  async fetch(request, env) {
    const result = await env.MEASUREMENT.getByName("measurement").run();
    return Response.json(result);
  },
};
