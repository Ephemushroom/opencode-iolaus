import { createServer, type ServerResponse } from "node:http"

export async function weeklyWorker(reply: (url: URL, response: ServerResponse) => unknown) {
  const requests: URL[] = []
  const server = createServer((request, response) => {
    if (request.method !== "GET") return response.writeHead(405).end()
    const url = new URL(request.url!, "http://127.0.0.1")
    requests.push(url)
    const body = reply(url, response)
    if (body !== undefined) response.end(JSON.stringify(body))
  })
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve))
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("No fixture port")
  return {
    origin: `http://127.0.0.1:${address.port}`, requests,
    close: () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve())
      server.closeAllConnections()
    }),
  }
}

export function weeklyPage(url: URL, rows: unknown[]) {
  const offset = Number(url.searchParams.get("offset")), limit = Number(url.searchParams.get("limit"))
  return { offset, limit, items: rows.slice(offset, offset + limit), hasMore: offset + limit < rows.length }
}
