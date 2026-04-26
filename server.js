const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static("public"));

const SIZE = 8;
const TARGET = 8;
const MINE_COUNT = 15;
const BOMB_CLUSTER_COUNT = 5;
const MIN_BOMB_CLUSTER_SIZE = 1;
const MAX_BOMB_CLUSTER_SIZE = 8;

const rooms = new Map();

function makeCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 5; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

function inside(r, c) { return r >= 0 && r < SIZE && c >= 0 && c < SIZE; }
function neighbors8(r, c) {
  const out = [];
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      if (dr === 0 && dc === 0) continue;
      const nr = r + dr, nc = c + dc;
      if (inside(nr, nc)) out.push([nr, nc]);
    }
  }
  return out;
}
function neighbors4(r, c) {
  return [[r - 1, c], [r + 1, c], [r, c - 1], [r, c + 1]].filter(([r, c]) => inside(r, c));
}
function randInt(a, b) { return Math.floor(Math.random() * (b - a + 1)) + a; }
function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function emptyBoard() {
  const board = [];
  for (let r = 0; r < SIZE; r++) {
    const row = [];
    for (let c = 0; c < SIZE; c++) {
      row.push({ r, c, type: "safe", number: 0, open: false, clusterId: null, owner: null });
    }
    board.push(row);
  }
  return board;
}

function placeMines(board) {
  const cells = [];
  for (let r = 0; r < SIZE; r++) for (let c = 0; c < SIZE; c++) cells.push([r, c]);
  shuffle(cells);
  for (let i = 0; i < MINE_COUNT; i++) {
    const [r, c] = cells[i];
    board[r][c].type = "mine";
  }
}

function calcNumbers(board) {
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const cell = board[r][c];
      if (cell.type !== "safe") continue;
      cell.number = neighbors8(r, c).filter(([nr, nc]) => board[nr][nc].type === "mine").length;
    }
  }
}

function convertZerosToBombs(board) {
  let clusterId = 1;
  const seen = new Set();
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const start = board[r][c];
      const key = r + "," + c;
      if (start.type !== "safe" || start.number !== 0 || seen.has(key)) continue;
      const queue = [[r, c]];
      seen.add(key);
      while (queue.length > 0) {
        const [cr, cc] = queue.shift();
        board[cr][cc].type = "bomb";
        board[cr][cc].clusterId = clusterId;
        for (const [nr, nc] of neighbors4(cr, cc)) {
          const nk = nr + "," + nc;
          const n = board[nr][nc];
          if (!seen.has(nk) && n.type === "safe" && n.number === 0) {
            seen.add(nk);
            queue.push([nr, nc]);
          }
        }
      }
      clusterId++;
    }
  }
  return clusterId;
}

function addExtraBombClusters(board, nextClusterId) {
  let clusterId = nextClusterId;
  for (let cl = 0; cl < BOMB_CLUSTER_COUNT; cl++) {
    const starts = [];
    for (let r = 0; r < SIZE; r++) for (let c = 0; c < SIZE; c++) {
      if (board[r][c].type === "safe" && board[r][c].number > 0) starts.push([r, c]);
    }
    if (starts.length === 0) return;
    const [sr, sc] = starts[randInt(0, starts.length - 1)];
    const wanted = randInt(MIN_BOMB_CLUSTER_SIZE, MAX_BOMB_CLUSTER_SIZE);
    board[sr][sc].type = "bomb";
    board[sr][sc].clusterId = clusterId;
    const frontier = [[sr, sc]];
    let count = 1;
    while (count < wanted && frontier.length > 0) {
      shuffle(frontier);
      const [r, c] = frontier.pop();
      const opts = shuffle(neighbors4(r, c).filter(([nr, nc]) => board[nr][nc].type === "safe" && board[nr][nc].number > 0));
      for (const [nr, nc] of opts) {
        if (count >= wanted) break;
        board[nr][nc].type = "bomb";
        board[nr][nc].clusterId = clusterId;
        frontier.push([nr, nc]);
        count++;
      }
    }
    clusterId++;
  }
}

function makeBoard() {
  const board = emptyBoard();
  placeMines(board);
  calcNumbers(board);
  const nextClusterId = convertZerosToBombs(board);
  addExtraBombClusters(board, nextClusterId);
  return board;
}

function publicRoom(room) {
  return {
    code: room.code,
    players: room.players.map(p => p ? { name: p.name } : null),
    currentPlayer: room.currentPlayer,
    scores: room.scores,
    gameOver: room.gameOver,
    message: room.message,
    board: room.board.map(row => row.map(cell => {
      if (!cell.open) return { open: false };
      return { open: true, type: cell.type, number: cell.number, owner: cell.owner, clusterId: cell.clusterId };
    }))
  };
}

function emitRoom(room) {
  io.to(room.code).emit("state", publicRoom(room));
}

function resetRoom(room) {
  room.board = makeBoard();
  room.currentPlayer = 0;
  room.scores = [0, 0];
  room.gameOver = false;
  room.message = "New game started.";
}

io.on("connection", socket => {
  socket.on("createRoom", ({ name }) => {
    let code;
    do code = makeCode(); while (rooms.has(code));
    const room = {
      code,
      players: [{ id: socket.id, name: name || "Player 1" }, null],
      board: makeBoard(),
      currentPlayer: 0,
      scores: [0, 0],
      gameOver: false,
      message: "Waiting for player 2..."
    };
    rooms.set(code, room);
    socket.join(code);
    socket.emit("joined", { code, playerIndex: 0 });
    emitRoom(room);
  });

  socket.on("joinRoom", ({ code, name }) => {
    code = String(code || "").trim().toUpperCase();
    const room = rooms.get(code);
    if (!room) return socket.emit("errorMessage", "Room not found.");
    let index = room.players.findIndex(p => p === null);
    if (index === -1) return socket.emit("errorMessage", "Room is full.");
    room.players[index] = { id: socket.id, name: name || `Player ${index + 1}` };
    room.message = "Both players joined. Game started.";
    socket.join(code);
    socket.emit("joined", { code, playerIndex: index });
    emitRoom(room);
  });

  socket.on("openCell", ({ code, r, c }) => {
    const room = rooms.get(code);
    if (!room || room.gameOver) return;
    const playerIndex = room.players.findIndex(p => p && p.id === socket.id);
    if (playerIndex !== room.currentPlayer) return socket.emit("errorMessage", "It is not your turn.");
    if (!inside(r, c)) return;
    const cell = room.board[r][c];
    if (cell.open) return;

    if (cell.type === "mine") {
      cell.open = true;
      cell.owner = playerIndex;
      room.scores[playerIndex]++;
      room.message = `${room.players[playerIndex].name} found a mine and plays again.`;
      if (room.scores[playerIndex] >= TARGET) {
        room.gameOver = true;
        room.message = `${room.players[playerIndex].name} wins!`;
      }
    } else if (cell.type === "bomb") {
      for (const row of room.board) for (const x of row) {
        if (x.type === "bomb" && x.clusterId === cell.clusterId) x.open = true;
      }
      room.message = `${room.players[playerIndex].name} opened a bomb area. Turn changed.`;
      room.currentPlayer = 1 - room.currentPlayer;
    } else {
      cell.open = true;
      room.message = `${room.players[playerIndex].name} opened a number. Turn changed.`;
      room.currentPlayer = 1 - room.currentPlayer;
    }

    const openedMines = room.board.flat().filter(x => x.type === "mine" && x.open).length;
    if (!room.gameOver && openedMines === MINE_COUNT) {
      room.gameOver = true;
      if (room.scores[0] > room.scores[1]) room.message = `${room.players[0].name} wins!`;
      else if (room.scores[1] > room.scores[0]) room.message = `${room.players[1].name} wins!`;
      else room.message = "Draw!";
    }
    emitRoom(room);
  });

  socket.on("newGame", ({ code }) => {
    const room = rooms.get(code);
    if (!room) return;
    if (!room.players.some(p => p && p.id === socket.id)) return;
    resetRoom(room);
    emitRoom(room);
  });

  socket.on("disconnect", () => {
    for (const [code, room] of rooms.entries()) {
      const idx = room.players.findIndex(p => p && p.id === socket.id);
      if (idx !== -1) {
        room.players[idx] = null;
        room.message = "A player disconnected.";
        emitRoom(room);
        setTimeout(() => {
          const r = rooms.get(code);
          if (r && r.players.every(p => p === null)) rooms.delete(code);
        }, 60000);
      }
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Mines Duel running on port ${PORT}`));
