const board = document.getElementById("chessboard");

const playButton = document.getElementById("play-button");
const resetButton = document.getElementById("reset-button");

const whiteStatus = document.getElementById("white-status");
const blackStatus = document.getElementById("black-status");

const turnText = document.getElementById("turn");
const moveCountText = document.getElementById("move-count");
const gameStatusText = document.getElementById("game-status");

const symbols = {
    K: "♔",
    Q: "♕",
    R: "♖",
    B: "♗",
    N: "♘",
    P: "♙",

    k: "♚",
    q: "♛",
    r: "♜",
    b: "♝",
    n: "♞",
    p: "♟"
};

let isPlaying = false;
let audioContext = null;

// =====================================
// MOVE TRAIL STYLING
// =====================================

const trailStyle = document.createElement("style");

trailStyle.textContent = `
    .square.move-trail {
        background: #35d65b !important;
        box-shadow: inset 0 0 0 3px #138c35,
                    0 0 12px rgba(30, 255, 90, 0.7);
        transition: background 0.1s ease;
    }

    .square.move-trail-final {
        background: #00ff55 !important;
        box-shadow: inset 0 0 0 4px #087c2a,
                    0 0 18px rgba(0, 255, 80, 0.9);
    }
`;

document.head.appendChild(trailStyle);

// =====================================
// SOUND EFFECTS
// =====================================

function setupAudio() {
    if (!audioContext) {
        const AudioContext =
            window.AudioContext || window.webkitAudioContext;

        if (AudioContext) {
            audioContext = new AudioContext();
        }
    }

    if (audioContext && audioContext.state === "suspended") {
        audioContext.resume();
    }
}

function playTone(frequency, duration, volume = 0.12, type = "sine") {
    if (!audioContext) return;

    const oscillator = audioContext.createOscillator();
    const gain = audioContext.createGain();

    oscillator.type = type;
    oscillator.frequency.value = frequency;

    gain.gain.setValueAtTime(volume, audioContext.currentTime);
    gain.gain.exponentialRampToValueAtTime(
        0.001,
        audioContext.currentTime + duration
    );

    oscillator.connect(gain);
    gain.connect(audioContext.destination);

    oscillator.start();
    oscillator.stop(audioContext.currentTime + duration);
}

function playMoveSound() {
    playTone(520, 0.09, 0.09, "triangle");
}

function playCaptureSound() {
    playTone(180, 0.16, 0.16, "square");
    setTimeout(() => playTone(110, 0.12, 0.1, "triangle"), 70);
}

function playCheckSound() {
    playTone(740, 0.13, 0.13);
    setTimeout(() => playTone(520, 0.18, 0.12), 140);
}

function playCheckmateSound() {
    playTone(440, 0.25, 0.14);
    setTimeout(() => playTone(550, 0.25, 0.14), 180);
    setTimeout(() => playTone(740, 0.45, 0.14), 360);
}

function playStartSound() {
    playTone(440, 0.12, 0.1);
    setTimeout(() => playTone(660, 0.2, 0.1), 140);
}

// =====================================
// CHESSBOARD
// =====================================

function parseFEN(fen) {
    const rows = fen.split(" ")[0].split("/");
    const pieces = [];

    for (const row of rows) {
        for (const character of row) {
            if (/^[1-8]$/.test(character)) {
                for (let i = 0; i < Number(character); i++) {
                    pieces.push("");
                }
            } else {
                pieces.push(character);
            }
        }
    }

    return pieces;
}

function drawBoard(fen, trail = []) {
    board.replaceChildren();

    const pieces = parseFEN(fen);

    for (let i = 0; i < 64; i++) {
        const row = Math.floor(i / 8);
        const col = i % 8;

        const square = document.createElement("div");

        square.className =
            (row + col) % 2 === 0
                ? "square light"
                : "square dark";

        square.dataset.index = i;

        const piece = pieces[i];

        square.textContent = symbols[piece] || "";

        if (piece) {
            square.classList.add(
                piece === piece.toUpperCase()
                    ? "white-piece"
                    : "black-piece"
            );
        }

        if (trail.includes(i)) {
            square.classList.add("move-trail");
        }

        if (trail.length && trail[trail.length - 1] === i) {
            square.classList.add("move-trail-final");
        }

        board.appendChild(square);
    }
}

// =====================================
// FIND THE PIECE THAT MOVED
// =====================================

function findMove(oldFEN, newFEN) {
    const oldBoard = parseFEN(oldFEN);
    const newBoard = parseFEN(newFEN);

    const sources = [];
    const destinations = [];

    for (let i = 0; i < 64; i++) {
        if (oldBoard[i] && !newBoard[i]) {
            sources.push(i);
        }

        if (newBoard[i] && oldBoard[i] !== newBoard[i]) {
            destinations.push(i);
        }
    }

    if (!sources.length || !destinations.length) {
        return null;
    }

    // Prefer the king when castling moves two pieces.

    let from = sources.find(i =>
        oldBoard[i] === "K" || oldBoard[i] === "k"
    );

    if (from === undefined) {
        from = sources[0];
    }

    const movingPiece = oldBoard[from];
    const isWhite = movingPiece === movingPiece.toUpperCase();

    let to = destinations.find(i => {
        const piece = newBoard[i];

        if (isWhite) {
            return piece === piece.toUpperCase();
        }

        return piece === piece.toLowerCase();
    });

    // Prefer matching piece types when possible.

    if (
        movingPiece &&
        movingPiece.toLowerCase() !== "p"
    ) {
        const matching = destinations.find(i =>
            newBoard[i] === movingPiece
        );

        if (matching !== undefined) {
            to = matching;
        }
    }

    if (to === undefined) {
        return null;
    }

    return {
        from,
        to,
        piece: movingPiece,
        captured: oldBoard[to] !== ""
    };
}

// =====================================
// CREATE THE MOVEMENT PATH
// =====================================

function createMovePath(from, to, piece) {
    const fromRow = Math.floor(from / 8);
    const fromCol = from % 8;

    const toRow = Math.floor(to / 8);
    const toCol = to % 8;

    const rowDifference = toRow - fromRow;
    const colDifference = toCol - fromCol;

    const rowStep = Math.sign(rowDifference);
    const colStep = Math.sign(colDifference);

    const path = [from];

    // KNIGHT: two squares, then one square.
    if (piece.toLowerCase() === "n") {
        let row = fromRow;
        let col = fromCol;

        if (Math.abs(colDifference) === 2) {
            for (let i = 0; i < 2; i++) {
                col += colStep;
                path.push(row * 8 + col);
            }

            row += rowStep;
            path.push(row * 8 + col);

        } else {
            for (let i = 0; i < 2; i++) {
                row += rowStep;
                path.push(row * 8 + col);
            }

            col += colStep;
            path.push(row * 8 + col);
        }

        return path;
    }

    // ALL OTHER PIECES:
    // Follow the straight or diagonal route.

    let row = fromRow;
    let col = fromCol;

    while (row !== toRow || col !== toCol) {
        row += rowStep;
        col += colStep;

        path.push(row * 8 + col);
    }

    return path;
}

// =====================================
// ANIMATE MOVE TRAIL
// =====================================

async function animateMove(oldFEN, newFEN, state) {
    const move = findMove(oldFEN, newFEN);

    if (!move) {
        return [];
    }

    const path = createMovePath(
        move.from,
        move.to,
        move.piece
    );

    // Play the appropriate move sound.

    const status = (state.status || "").toLowerCase();

    if (status.includes("checkmate")) {
        playCheckmateSound();
    } else if (status.includes("check")) {
        playCheckSound();
    } else if (move.captured) {
        playCaptureSound();
    } else {
        playMoveSound();
    }

    const highlighted = [];

    // Light up each square along the route.

    for (const squareIndex of path) {
        if (!isPlaying) return [];

        const square = board.querySelector(
            `[data-index="${squareIndex}"]`
        );

        if (square) {
            square.classList.add("move-trail");
            highlighted.push(squareIndex);
        }

        await pause(130);
    }

    await pause(250);

    return highlighted;
}

// =====================================
// GAME STATE
// =====================================

function renderState(state, trail = []) {
    drawBoard(state.fen, trail);

    turnText.textContent = state.gameStarted
        ? `Turn: ${state.turnName}`
        : "Turn: Not started";

    moveCountText.textContent = `Moves: ${state.moveCount}`;

    gameStatusText.textContent =
        `Game status: ${state.status}`;

    if (!state.gameStarted) {
        whiteStatus.textContent = "Waiting...";
        blackStatus.textContent = "Waiting...";
        return;
    }

    whiteStatus.textContent =
        state.lastPlayer === "White AI"
            ? `Played ${state.lastMoveSAN}`
            : state.turn === "w" && !state.gameOver
                ? "Thinking..."
                : "Waiting...";

    blackStatus.textContent =
        state.lastPlayer === "Black AI"
            ? `Played ${state.lastMoveSAN}`
            : state.turn === "b" && !state.gameOver
                ? "Thinking..."
                : "Waiting...";

    if (state.gameOver) {
        whiteStatus.textContent = state.status;
        blackStatus.textContent = state.status;
    }
}

// =====================================
// SERVER REQUESTS
// =====================================

async function apiRequest(route, method = "GET") {
    const response = await fetch(route, { method });
    const data = await response.json();

    if (!response.ok) {
        throw new Error(data.error || "Something went wrong.");
    }

    return data;
}

function pause(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// =====================================
// PLAY GAME
// =====================================

async function playGame() {
    if (isPlaying) return;

    setupAudio();

    isPlaying = true;
    playButton.disabled = true;

    gameStatusText.textContent = "Game status: Starting...";

    try {
        let state = await apiRequest("/api/start", "POST");

        renderState(state);

        playStartSound();

        while (isPlaying && !state.gameOver) {

            if (state.turn === "w") {
                whiteStatus.textContent = "Thinking...";
            } else {
                blackStatus.textContent = "Thinking...";
            }

            await pause(500);

            if (!isPlaying) break;

            const previousState = state;

            const nextState = await apiRequest(
                "/api/step",
                "POST"
            );

            if (!isPlaying) break;

            // Animate the route BEFORE showing the new position.

            const trail = await animateMove(
                previousState.fen,
                nextState.fen,
                nextState
            );

            if (!isPlaying) break;

            state = nextState;

            renderState(state, trail);

            if (state.usedFallback) {
                gameStatusText.textContent +=
                    " (A legal backup move was used.)";
            }

            await pause(800);
        }

    } catch (error) {
        if (isPlaying) {
            gameStatusText.textContent =
                `Game status: ${error.message}`;

            whiteStatus.textContent = "Stopped";
            blackStatus.textContent = "Stopped";
        }

    } finally {
        isPlaying = false;
        playButton.disabled = false;
    }
}

// =====================================
// RESET GAME
// =====================================

async function resetGame() {
    isPlaying = false;
    playButton.disabled = false;

    try {
        const state = await apiRequest("/api/reset", "POST");

        renderState(state);

    } catch (error) {
        gameStatusText.textContent =
            `Game status: ${error.message}`;
    }
}

// =====================================
// BUTTONS
// =====================================

playButton.addEventListener("click", playGame);
resetButton.addEventListener("click", resetGame);

// =====================================
// INITIAL BOARD
// =====================================

apiRequest("/api/state")
    .then(renderState)
    .catch(error => {
        gameStatusText.textContent =
            `Game status: ${error.message}`;
    });
