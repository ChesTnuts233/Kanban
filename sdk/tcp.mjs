// 来自 HUB TypeScript SDK；见 SOURCE.json 和 LICENSE。
import { createConnection,             } from "node:net";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
                                                      
import {
  HubClient,
  HubRpcError,
                     
                       
                       
} from "./index.mjs";

/** TCP 与 stdio 共用的 UTF-8 按行帧实现。 */
export class StdioLineTransport                          {
  #buffer = Buffer.alloc(0);
  #lines           = [];
  #waiters                                                                     =
    [];
  #closed        ;
  #writes = new Map                                ();
           reader          ;
           writer          ;
           maxFrameBytes        ;
           ownsStreams         ;
           writeTimeoutMs        ;
  constructor(
    reader           = process.stdin,
    writer           = process.stdout,
    maxFrameBytes = 8 * 1024 * 1024,
    ownsStreams = false,
    writeTimeoutMs = 10_000,
  ) {
    this.reader = reader;
    this.writer = writer;
    this.maxFrameBytes = maxFrameBytes;
    this.ownsStreams = ownsStreams;
    this.writeTimeoutMs = writeTimeoutMs;
    reader.on("data", this.#data);
    reader.on("end", this.#end);
    reader.on("close", this.#end);
    reader.on("error", this.#error);
    writer.on("error", this.#error);
  }
  #data = (chunk        ) => {
    if (this.#closed) return;
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    for (;;) {
      const newline = this.#buffer.indexOf(10);
      if (newline < 0) {
        if (this.#buffer.length > this.maxFrameBytes)
          this.#error(new Error("HUB frame exceeds configured maximum"));
        return;
      }
      if (newline > this.maxFrameBytes) {
        this.#error(new Error("HUB frame exceeds configured maximum"));
        return;
      }
      const line = this.#buffer.subarray(0, newline).toString("utf8");
      this.#buffer = this.#buffer.subarray(newline + 1);
      const waiter = this.#waiters.shift();
      if (waiter) waiter.resolve(line);
      else this.#lines.push(line);
    }
  };
  #end = () =>
    this.#error(
      new Error(
        this.#buffer.length
          ? "Unterminated HUB frame"
          : "HUB connection closed",
      ),
    );
  #error = (error       ) => {
    if (this.#closed) return;
    this.#closed = error;
    for (const finish of [...this.#writes.values()]) finish(error);
    for (const waiter of this.#waiters.splice(0)) waiter.reject(error);
    if (this.ownsStreams) {
      this.reader.destroy();
      if (this.writer !== (this.reader           )) this.writer.destroy();
    }
  };
  async send(line        )                {
    if (this.#closed) throw this.#closed;
    if (Buffer.byteLength(line) > this.maxFrameBytes)
      throw new Error("HUB frame exceeds configured maximum");
    await new Promise      ((resolve, reject) => {
      const key = {};
      const finish = (error               ) => {
        if (!this.#writes.delete(key)) return;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(
        () => this.#error(new HubRpcError(-32004, "HUB write timed out")),
        this.writeTimeoutMs,
      );
      this.#writes.set(key, finish);
      try {
        this.writer.write(line + "\n", finish);
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }
  async receive()                  {
    const line = this.#lines.shift();
    if (line !== undefined) return line;
    if (this.#closed) throw this.#closed;
    return new Promise((resolve, reject) =>
      this.#waiters.push({ resolve, reject }),
    );
  }
  async close()                {
    this.#error(new Error("HUB transport closed"));
    this.reader.off("data", this.#data);
    this.reader.off("end", this.#end);
    this.reader.off("close", this.#end);
    if (!this.ownsStreams) this.reader.pause();
  }
}

export class TcpLineTransport extends StdioLineTransport {
          constructor(socket        , maxFrameBytes        ) {
    super(socket, socket, maxFrameBytes, true);
  }
  static async connect(
    host        ,
    port        ,
    maxFrameBytes = 8 * 1024 * 1024,
    timeoutMs = 10_000,
  )                            {
    const socket = createConnection({ host, port });
    try {
      await new Promise      ((resolve, reject) => {
        const timer = setTimeout(() => {
          socket.destroy();
          reject(new Error("HUB TCP connect timed out"));
        }, timeoutMs);
        socket.once("connect", () => {
          clearTimeout(timer);
          resolve();
        });
        socket.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
      });
      return new TcpLineTransport(socket, maxFrameBytes);
    } catch (error) {
      socket.destroy();
      throw error;
    }
  }
}
async function endpointTarget(
  path        ,
  toolId        ,
)                           {
  const info = JSON.parse(await readFile(path, "utf8"))     
                  
                 
                  
   ;
  return {
    transport: await TcpLineTransport.connect(
      info.host ?? "127.0.0.1",
      info.port,
    ),
    token: info.token,
    toolId,
  };
}
export async function connectFromEndpointFile(
  path        ,
  toolId        ,
  version                  = { major: 1, minor: 0 },
)                     {
  const target = await endpointTarget(path, toolId);
  const client = await HubClient.handshake(
    target.transport,
    target.token,
    toolId,
    version,
  );
  client.setReconnect(() => endpointTarget(path, toolId));
  return client;
}
async function environmentTarget(toolId        )                           {
  const endpoint =
    process.env.HUB_ENDPOINT ??
    (process.env.HUB_HOME
      ? join(process.env.HUB_HOME, "run", "endpoint.json")
      : undefined);
  if (!endpoint) throw new Error("HUB_ENDPOINT or HUB_HOME is required");
  if (endpoint.endsWith(".json")) {
    return endpointTarget(endpoint, toolId);
  }
  const token = process.env.HUB_TOKEN;
  if (!token) throw new Error("HUB_TOKEN is required");
  if (endpoint === "stdio")
    return { transport: new StdioLineTransport(), token, toolId };
  const separator = endpoint.lastIndexOf(":");
  if (separator < 1) throw new Error("Invalid HUB_ENDPOINT");
  return {
    transport: await TcpLineTransport.connect(
      endpoint.slice(0, separator).replace(/^\[|\]$/g, ""),
      Number(endpoint.slice(separator + 1)),
    ),
    token,
    toolId,
  };
}
export async function connectFromEnvironment(
  toolId = process.env.HUB_TOOL_ID,
  version                  = { major: 1, minor: 0 },
)                     {
  if (!toolId) throw new Error("HUB_TOOL_ID is required");
  const target = await environmentTarget(toolId);
  const client = await HubClient.handshake(
    target.transport,
    target.token,
    toolId,
    version,
  );
  if (process.env.HUB_ENDPOINT !== "stdio")
    client.setReconnect(() => environmentTarget(toolId));
  return client;
}
