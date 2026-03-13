import express from "express";
import { createServer } from "http";
import { Server } from "socket.io";
import path from "path";
import { fileURLToPath } from "url";
import { createServer as createViteServer } from "vite";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const httpServer = createServer(app);
  const io = new Server(httpServer, {
    cors: { origin: "*" },
  });

  const PORT = parseInt(process.env.PORT ?? process.env.ADMIN_PORT ?? '3000', 10);

  // Game Constants
  const TICK_RATE = 20; // 20ms update interval as requested
  const DELAY_MS = 4000; // 4 seconds delay for players
  const WAITING_TIME = 5000; // 5 seconds between rounds

  // Game State
  let gameState = {
    status: "waiting", // 'waiting', 'flying', 'crashed'
    multiplier: 1.0,
    crashPoint: 2.0,
    startTime: Date.now(),
    nextManualTarget: null as number | null,
    nextCrashPoint: null as number | null,
    roundId: 0,
    lastCrashPoints: [] as number[],
    activeBets: [] as any[],
    isSessionActive: true,
    nextSessionTime: "",
  };

  // Round tracking
  let currentRound: { roundId: number; crashMultiplier: number; startTime: number; crashAt?: number } | null = null;

  // Buffer for delayed state (kept for limited compatibility, but not used for multiplier streaming)
  let stateBuffer: any[] = [];

  function generateCrashPoint() {
    const rand = Math.random();
    if (rand < 0.05) return 1.0;
    // Standard Aviator-like formula
    const val = 1 / (1 - Math.random());
    return parseFloat(Math.max(1.0, val).toFixed(2));
  }

  // Ensure a next crash point is prepared on startup
  if (gameState.nextCrashPoint === null) {
    gameState.nextCrashPoint = generateCrashPoint();
  }

  function updateGame() {
    const now = Date.now();

    if (!gameState.isSessionActive) {
      // If session is inactive, keep game in waiting state
      gameState.status = "waiting";
      gameState.multiplier = 1.0;
      gameState.startTime = now;
      // Ensure there is a prepared next crash point for the upcoming round
      if (gameState.nextCrashPoint === null) {
        gameState.nextCrashPoint = gameState.nextManualTarget ?? generateCrashPoint();
      }
      
      const currentState = { ...gameState, serverTime: now };
      io.to("admin").emit("gameUpdate", currentState);
      // For players, do not reveal the actual crashPoint for the active/flying round,
      // but reveal the prepared next crash point that will be used when the round starts.
      const { crashPoint, nextManualTarget, ...rest } = currentState;
      const sanitizedState = { ...rest, nextCrashPoint: currentState.nextCrashPoint };
      io.to("players").emit("gameUpdate", sanitizedState);
      return;
    }

    if (gameState.status === "waiting") {
      const elapsed = now - gameState.startTime;
      if (elapsed >= WAITING_TIME) {
        // Transition to flying: compute authoritative startTime and crashPoint
        gameState.status = "flying";
        gameState.multiplier = 1.0;
        gameState.startTime = now;
        if (gameState.nextCrashPoint !== null) {
          gameState.crashPoint = gameState.nextCrashPoint;
        } else {
          gameState.crashPoint = gameState.nextManualTarget ?? generateCrashPoint();
        }

        // Start a new authoritative round record and compute crash timestamp
        gameState.roundId = (gameState.roundId || 0) + 1;
        const crashMillis = Math.log(gameState.crashPoint) / 0.00006; // solve exp(0.00006*t) = crashPoint => t = ln(crashPoint)/0.00006
        currentRound = { roundId: gameState.roundId, crashMultiplier: gameState.crashPoint, startTime: now, crashAt: now + Math.ceil(crashMillis) } as any;

        // Clear next-round indicators
        gameState.nextManualTarget = null;
        gameState.nextCrashPoint = null;
        // Reset bets for new round - clear previous bets
        gameState.activeBets = [];

        // Announce round start to all clients; clients compute multiplier locally from startTime
        const payload = { roundId: currentRound.roundId, startTime: currentRound.startTime, crashPoint: currentRound.crashMultiplier };
        io.to("players").emit("round_start", payload);
        io.to("admin").emit("round_start", payload);
      }
    } else if (gameState.status === "flying") {
      // Determine crash using deterministic crashAt computed at round start
      if (currentRound && (now >= (currentRound as any).crashAt)) {
        gameState.multiplier = gameState.crashPoint;
        gameState.status = "crashed";
        gameState.startTime = now;
        gameState.lastCrashPoints = [gameState.crashPoint, ...gameState.lastCrashPoints].slice(0, 10);

        // Notify clients the round ended (for sync). Clients primarily compute locally.
        const endPayload = { crashMultiplier: gameState.crashPoint, roundId: currentRound?.roundId ?? null, serverTime: now };
        io.to("players").emit("round_end", endPayload);
        io.to("admin").emit("round_end", endPayload);

        // Clear currentRound as it has ended
        currentRound = null;
      }
    } else if (gameState.status === "crashed") {
      const elapsed = now - gameState.startTime;
      if (elapsed >= 3000) {
        gameState.status = "waiting";
        gameState.multiplier = 1.0;
        gameState.startTime = now;
        // Prepare next crash point for upcoming waiting round
        if (gameState.nextCrashPoint === null) {
          gameState.nextCrashPoint = gameState.nextManualTarget ?? generateCrashPoint();
        }
      }
    }

    // Record current state for buffer (kept for history/diagnostics)
    const currentState = { ...gameState, serverTime: now };
    stateBuffer.push(currentState);

    // Keep buffer size reasonable
    const maxBufferSize = (15000 / TICK_RATE);
    if (stateBuffer.length > maxBufferSize) {
      stateBuffer.shift();
    }

    // Broadcast to Admin (Real-time)
    io.to("admin").emit("gameUpdate", currentState);
    // Broadcast to Players: for WAITING, reveal the prepared nextCrashPoint so UI can show upcoming value
    if (gameState.status === "waiting") {
      const { crashPoint, nextManualTarget, ...rest } = currentState as any;
      const sanitizedState = { ...rest, nextCrashPoint: currentState.nextCrashPoint ?? null };
      io.to("players").emit("gameUpdate", sanitizedState);
    } else {
      // For flying/crashed we no longer stream authoritative multiplier; clients compute locally from round_start
      // Still emit a sanitized state for compatibility without revealing sensitive server internals.
      const { crashPoint, nextManualTarget, ...rest } = currentState as any;
      const sanitizedState: any = { ...rest, nextCrashPoint: currentState.nextCrashPoint ?? null };
      io.to("players").emit("gameUpdate", sanitizedState);
    }
  }
  setInterval(updateGame, TICK_RATE);

  io.on("connection", (socket) => {
    socket.on("join", (role) => {
      if (role === "admin") {
        socket.leave("players");
        socket.join("admin");
        console.log("Admin joined");
      } else {
        socket.leave("admin");
        socket.join("players");
        console.log("Player joined");
      }
    });

    socket.on("setNextTarget", (target) => {
      // In a real app, verify admin role here
      const parsed = parseFloat(target as any);
      if (!isNaN(parsed) && parsed >= 1.0) {
        // Set both nextManualTarget and nextCrashPoint so the prepared value is used
        gameState.nextManualTarget = parsed;
        gameState.nextCrashPoint = parsed;
        console.log(`Manual target set: ${parsed}`);
      }
    });

    socket.on("forceCrash", () => {
      if (gameState.status === "flying") {
        gameState.crashPoint = gameState.multiplier;
      }
    });

    socket.on("toggleSession", (active) => {
      gameState.isSessionActive = active;
      console.log(`Session active: ${active}`);
    });

    socket.on("setNextSessionTime", (time) => {
      gameState.nextSessionTime = time;
      console.log(`Next session time set: ${time}`);
    });

    socket.on("placeBet", (bet) => {
      // bet: { user: string, amount: number, autoCashout?: number }
      const newBet = {
        ...bet,
        id: socket.id,
        cashedOut: false,
        time: new Date().toLocaleTimeString()
      };
      // Only keep bets for the current/upcoming round
      if (gameState.status === "waiting" || gameState.status === "flying") {
        gameState.activeBets.push(newBet);
        io.to("admin").emit("betPlaced", newBet);
      }
    });

    socket.on("cashOut", () => {
      const bet = gameState.activeBets.find(b => b.id === socket.id && !b.cashedOut);
      // Validate cashout using server time and deterministic exponential formula
      if (bet && currentRound && gameState.status === "flying") {
        const now = Date.now();
        const elapsed = now - (currentRound as any).startTime; // ms
        const serverMultiplier = Math.exp(0.00006 * elapsed);
        const crashMult = (currentRound as any).crashMultiplier;
        if (serverMultiplier >= crashMult) {
          // Too late — round already crashed on server, player loses
          bet.cashedOut = false;
          bet.multiplierAtCrash = crashMult;
          bet.winAmount = 0;
          io.to("admin").emit("betCrashed", bet);
        } else {
          // Valid cashout
          bet.cashedOut = true;
          bet.multiplierAtCashout = parseFloat(serverMultiplier.toFixed(2));
          bet.winAmount = bet.amount * bet.multiplierAtCashout;
          io.to("admin").emit("betCashedOut", bet);
        }
      }
    });

    socket.on("disconnect", () => {
      // Optionally remove bets or keep them for history
    });
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
