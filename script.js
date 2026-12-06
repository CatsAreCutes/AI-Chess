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

function drawBoard(fen) {
    board.replaceChildren();

    const rows = fen.split(" ")[0].split("/");

    for (let row = 0; row < 8; row++) {
        let col = 0;

        function addSquare(piece = "") {
            const square = document.createElement("div");

            square.className =
                (row + col) % 2 === 0
                    ? "square light"
                    : "square dark";

            square.textContent = symbols[piece] || "";

            if (piece) {
                square.classList.add(
                    piece === piece.toUpperCase()
                        ? "white-piece"
                        : "black-piece"
                );
            }

            board.appendChild(square);
            col++;
        }

        for (const character of rows[row]) {
            if (/^[1-8]$/.test(character)) {
                for (let i = 0; i < Number(character); i++) {
                    addSquare();
                }
            } else {
                addSquare(character);
            }
        }

        while (col < 8) {
            addSquare();
        }
    }
}

function renderState(state) {
    drawBoard(state.fen);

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

async function playGame() {
    if (isPlaying) return;

    isPlaying = true;
    playButton.disabled = true;

    gameStatusText.textContent = "Game status: Starting...";

    try {
        let state = await apiRequest("/api/start", "POST");

        renderState(state);

        while (isPlaying && !state.gameOver) {

            if (state.turn === "w") {
                whiteStatus.textContent = "Thinking...";
            } else {
                blackStatus.textContent = "Thinking...";
            }

            await pause(500);

            if (!isPlaying) break;

            state = await apiRequest("/api/step", "POST");

            renderState(state);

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

playButton.addEventListener("click", playGame);
resetButton.addEventListener("click", resetGame);

apiRequest("/api/state")
    .then(renderState)
    .catch(error => {
        gameStatusText.textContent =
            `Game status: ${error.message}`;
    });
