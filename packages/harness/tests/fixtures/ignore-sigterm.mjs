// Stand-in server entry that boots like the real one but ignores SIGTERM.
import { createServer } from "node:http";

process.on("SIGTERM", () => console.error("ignoring SIGTERM"));
const server = createServer((_req, res) => res.end());
server.listen(0, () => {
  const addr = server.address();
  const port = typeof addr === "object" && addr !== null ? addr.port : 0;
  console.log(`listening on http://localhost:${port}`);
});
