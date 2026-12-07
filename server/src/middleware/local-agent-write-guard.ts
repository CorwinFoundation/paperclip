import { readFile, readdir, readlink } from "node:fs/promises";
import { isIPv4 } from "node:net";
import type { Socket } from "node:net";
import { and, eq } from "drizzle-orm";
import { heartbeatRuns, type Db } from "@paperclipai/db";
import type { RequestHandler } from "express";
import { verifyLocalAgentJwt } from "../agent-auth-jwt.js";
import { runningProcesses } from "../adapters/utils.js";
import { logger } from "./logger.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const UID_ENV = "PAPERCLIP_LOCAL_TRUSTED_BOARD_UIDS";

export function parseLocalTrustedBoardUids(value: string | undefined, bindHost: string): Set<number> | null {
  if (value === undefined) return null;
  if (process.platform !== "linux" || bindHost !== "127.0.0.1") {
    throw new Error(`${UID_ENV} requires Linux and an IPv4 loopback bind at 127.0.0.1`);
  }

  const entries = value.split(",").map((entry) => entry.trim());
  if (entries.some((entry) => !/^\d+$/.test(entry) || Number(entry) >= 0xffffffff)) {
    throw new Error(`${UID_ENV} must be a comma-separated list of numeric OS user IDs`);
  }
  const uids = new Set(entries.map(Number));
  if (uids.has(process.getuid?.() ?? -1)) {
    throw new Error(`${UID_ENV} must exclude the Paperclip server and local agent OS user`);
  }
  return uids;
}

function procTcpAddress(address: string | undefined, port: number | undefined) {
  if (!address || !port) return null;
  const ip = address.replace(/^::ffff:/i, "");
  if (!isIPv4(ip)) return null;
  const hex = ip.split(".").reverse().map((octet) => Number(octet).toString(16).padStart(2, "0")).join("");
  return `${hex}:${port.toString(16).padStart(4, "0")}`.toUpperCase();
}

async function findLocalTcpPeer(socket: Socket) {
  // Match the client end of the actual TCP connection. Forwarded headers and
  // an HTTP run ID cannot establish the OS identity of the caller.
  const client = procTcpAddress(socket.remoteAddress, socket.remotePort);
  const server = procTcpAddress(socket.localAddress, socket.localPort);
  if (!client || !server) return null;

  const table = await readFile("/proc/net/tcp", "utf8");
  for (const line of table.split("\n")) {
    const [, local, remote, state, , , , uid, , inode] = line.trim().split(/\s+/);
    if (local === client && remote === server && state === "01") {
      if (!uid || !inode || !/^\d+$/.test(uid) || !/^[1-9]\d*$/.test(inode)) return null;
      return { uid: Number(uid), inode };
    }
  }
  return null;
}

async function processTreeOwnsSocket(rootPid: number, inode: string) {
  const visited = new Set<number>();
  const pending = [rootPid];
  const socketLink = `socket:[${inode}]`;

  while (pending.length > 0) {
    const pid = pending.pop()!;
    if (visited.has(pid)) continue;
    visited.add(pid);

    // A command may finish while procfs is being read. A vanished entry
    // provides no evidence that this run owns the connection.
    const directory = `/proc/${pid}`;
    const fds = await readdir(`${directory}/fd`).catch(() => []);
    const targets = await Promise.all(fds.map((fd) => readlink(`${directory}/fd/${fd}`).catch(() => null)));
    if (targets.includes(socketLink)) return true;

    // Linux parents may spawn children from any of their threads.
    const tasks = await readdir(`${directory}/task`).catch(() => []);
    for (const task of tasks) {
      const children = await readFile(`${directory}/task/${task}/children`, "utf8").catch(() => "");
      for (const child of children.trim().split(/\s+/)) {
        if (/^[1-9]\d*$/.test(child)) pending.push(Number(child));
      }
    }
  }
  return false;
}

export function localAgentWriteGuard(db: Db, trustedBoardUids: ReadonlySet<number>): RequestHandler {
  return async (req, res, next) => {
    if (SAFE_METHODS.has(req.method)) return next();

    try {
      const peer = await findLocalTcpPeer(req.socket);
      if (peer && trustedBoardUids.has(peer.uid)) return next();

      const { type, source, runId, companyId, agentId } = req.actor;
      if (peer && type === "agent" && runId && companyId && agentId) {
        const running = runningProcesses.get(runId);
        const child = running?.child;
        const token = req.header("authorization")?.slice("Bearer ".length).trim();
        const signedRun = source === "agent_jwt" && token ? verifyLocalAgentJwt(token)?.run_id : null;
        const credentialMatches = source === "agent_key" || signedRun === runId;
        if (credentialMatches && child?.pid && child.exitCode === null && child.signalCode === null
          && await processTreeOwnsSocket(child.pid, peer.inode)) {
          const owner = await db
            .select({ id: heartbeatRuns.id })
            .from(heartbeatRuns)
            .where(and(
              eq(heartbeatRuns.id, runId),
              eq(heartbeatRuns.companyId, companyId),
              eq(heartbeatRuns.agentId, agentId),
            ))
            .then((rows) => rows[0] ?? null);
          if (owner && child.exitCode === null && child.signalCode === null) return next();
        }
      }
    } catch (err) {
      logger.warn({ err }, "Could not verify the local API write peer");
    }
    res.status(401).json({ error: "Agent authentication required for this local API write" });
  };
}
