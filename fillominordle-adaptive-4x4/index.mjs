/** Zero-dependency adaptive 4x4 Fillomino judge for browsers and Node.js. */
export const BOARD_SIZE = 4;
export const CELL_COUNT = 16;
export const WIN_PATTERN = 'G'.repeat(CELL_COUNT);
const FULL_MASK = 0xffff;
const COLORS = Object.freeze({ G: 'green', Y: 'yellow', B: 'gray' });
const NEIGHBORS = Array.from({ length: CELL_COUNT }, (_, i) =>
  Array.from({ length: CELL_COUNT }, (_, j) => j).filter(j =>
    Math.abs(Math.floor(i / BOARD_SIZE) - Math.floor(j / BOARD_SIZE)) +
    Math.abs(i % BOARD_SIZE - j % BOARD_SIZE) === 1));
const NEIGHBOR_MASKS = NEIGHBORS.map(indices => indices.reduce((mask, i) => mask | (1 << i), 0));

export class InvalidGuessError extends Error {
  constructor(message, code = 'INVALID_BOARD') {
    super(message);
    this.name = 'InvalidGuessError';
    this.code = code;
  }
}

/** Accept a 4x4 array, flat array, or comma/whitespace-separated string. */
export function normalizeBoard(input) {
  let board;
  if (typeof input === 'string') {
    const value = input.trim();
    if (/^[1-9]{16}$/.test(value)) board = [...value].map(Number);
    else if (/^\d+(?:[\s,]+\d+){15}$/.test(value)) board = value.split(/[\s,]+/).map(Number);
  } else if (Array.isArray(input)) {
    board = input.length === BOARD_SIZE && input.every(row => Array.isArray(row) && row.length === BOARD_SIZE)
      ? input.flat() : input.slice();
  }
  if (!board || board.length !== CELL_COUNT || Array.from(board).some(value => !Number.isInteger(value) || value < 1 || value > CELL_COUNT)) {
    throw new InvalidGuessError('棋盘必须按行填写 16 个 1～16 的整数。', 'INVALID_FORMAT');
  }
  return board;
}

function regionsOf(board) {
  const seen = new Set();
  const regions = [];
  for (let start = 0; start < CELL_COUNT; start++) {
    if (seen.has(start)) continue;
    const cells = [start];
    seen.add(start);
    for (let p = 0; p < cells.length; p++) {
      for (const next of NEIGHBORS[cells[p]]) {
        if (!seen.has(next) && board[next] === board[start]) {
          seen.add(next);
          cells.push(next);
        }
      }
    }
    regions.push({ value: board[start], size: cells.length, cells });
  }
  return regions;
}

export function validateBoard(input) {
  let board;
  try { board = normalizeBoard(input); }
  catch (error) {
    if (!(error instanceof InvalidGuessError)) throw error;
    return { valid: false, code: error.code, message: error.message, regions: [] };
  }
  const regions = regionsOf(board).filter(region => region.size !== region.value);
  return regions.length
    ? { valid: false, code: 'INVALID_REGIONS', message: '每个同数字四连通块的格数必须等于该数字。', regions }
    : { valid: true, code: null, message: '', regions: [] };
}

/** Score is the number of maximal four-connected regions. */
export function evaluateBoard(input) { return regionsOf(normalizeBoard(input)).length; }

/** Numerically stable softmax, including large arrays of candidate scores. */
export function softmax(scores, temperature = 1) {
  if (!Array.isArray(scores) || Array.from(scores).some(score => !Number.isFinite(score))) {
    throw new TypeError('scores must be an array of finite numbers.');
  }
  if (!Number.isFinite(temperature) || temperature <= 0) {
    throw new TypeError('temperature must be a positive finite number.');
  }
  if (scores.length === 0) return [];
  let max = -Infinity;
  for (const score of scores) if (score > max) max = score;
  const weights = scores.map(score => Math.exp((score - max) / temperature));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  return weights.map(weight => weight / total);
}

const encode = board => String.fromCharCode(...board.map(value => value + 64));
const decode = key => [...key].map(char => char.charCodeAt(0) - 64);

function connectedShapesByCell() {
  const byCell = Array.from({ length: CELL_COUNT }, () => []);
  for (let mask = 1; mask <= FULL_MASK; mask++) {
    let reached = mask & -mask;
    let previous;
    do {
      previous = reached;
      for (let i = 0; i < CELL_COUNT; i++) if (reached & (1 << i)) reached |= NEIGHBOR_MASKS[i] & mask;
    } while (reached !== previous);
    if (reached !== mask) continue;
    const cells = [];
    let boundary = 0;
    for (let i = 0; i < CELL_COUNT; i++) {
      if (mask & (1 << i)) { cells.push(i); boundary |= NEIGHBOR_MASKS[i]; }
    }
    const shape = { mask, size: cells.length, boundary: boundary & ~mask, cells };
    for (const i of cells) byCell[i].push(shape);
  }
  return byCell;
}

let cachedEntries;
function boardEntries() {
  if (cachedEntries) return cachedEntries;
  const byCell = connectedShapesByCell();
  const cellsBySize = new Uint16Array(CELL_COUNT + 1);
  const board = Array(CELL_COUNT).fill(0);
  const entries = [];
  function visit(used, regionCount) {
    if (used === FULL_MASK) {
      entries.push({ key: encode(board), score: regionCount });
      return;
    }
    const free = (~used & FULL_MASK) & -(~used & FULL_MASK);
    const first = 31 - Math.clz32(free);
    for (const shape of byCell[first]) {
      if ((shape.mask & used) || (shape.boundary & cellsBySize[shape.size])) continue;
      cellsBySize[shape.size] |= shape.mask;
      for (const i of shape.cells) board[i] = shape.size;
      visit(used | shape.mask, regionCount + 1);
      cellsBySize[shape.size] ^= shape.mask;
    }
  }
  visit(0, 0);
  entries.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  cachedEntries = entries;
  return cachedEntries;
}

/** All legal 4x4 boards, with rotations and reflections counted separately. */
export function enumerateBoards() { return boardEntries().map(entry => decode(entry.key)); }

function checkMode(mode) {
  if (mode !== 'wordle' && mode !== 'presence') throw new TypeError('feedbackMode must be "wordle" or "presence".');
}

function patternFor(guess, answer, mode) {
  const pattern = Array(CELL_COUNT).fill('B');
  if (mode === 'presence') {
    for (let i = 0; i < CELL_COUNT; i++) {
      pattern[i] = guess[i] === answer[i] ? 'G' : answer.includes(guess[i]) ? 'Y' : 'B';
    }
  } else {
    const unused = new Uint8Array(CELL_COUNT + 1);
    for (let i = 0; i < CELL_COUNT; i++) {
      if (guess[i] === answer[i]) pattern[i] = 'G';
      else unused[answer.charCodeAt(i) - 64]++;
    }
    for (let i = 0; i < CELL_COUNT; i++) {
      const value = guess.charCodeAt(i) - 64;
      if (pattern[i] !== 'G' && unused[value] > 0) {
        pattern[i] = 'Y';
        unused[value]--;
      }
    }
  }
  return pattern.join('');
}

export function scoreGuess(guess, answer, feedbackMode = 'wordle') {
  checkMode(feedbackMode);
  const pattern = patternFor(encode(normalizeBoard(guess)), encode(normalizeBoard(answer)), feedbackMode);
  return { pattern, feedback: [...pattern].map(char => COLORS[char]) };
}

const copyRecord = record => ({ ...record, guess: record.guess.slice(), feedback: record.feedback.slice() });

export class AdaptiveFillomino4x4 {
  #options;
  #candidates;
  #history = [];
  #won = false;
  #randomState;

  constructor(options = {}) {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('options must be an object.');
    const { feedbackMode = 'wordle', requireValidGuess = true,
      temperature = 1, seed = Math.floor(Math.random() * 0x100000000) } = options;
    checkMode(feedbackMode);
    if (typeof requireValidGuess !== 'boolean') throw new TypeError('requireValidGuess must be a boolean.');
    if (!Number.isFinite(temperature) || temperature <= 0) throw new TypeError('temperature must be a positive finite number.');
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new TypeError('seed must be an unsigned 32-bit integer.');
    this.#options = Object.freeze({ feedbackMode, requireValidGuess, temperature, seed });
    this.#candidates = boardEntries().slice();
    this.#randomState = seed;
  }

  #nextRandom() {
    this.#randomState = (Math.imul(this.#randomState, 1664525) + 1013904223) >>> 0;
    return this.#randomState / 0x100000000;
  }

  submit(input) {
    if (this.#won) throw new InvalidGuessError('本局已经结束，请先 reset()。', 'GAME_OVER');
    const guess = normalizeBoard(input);
    if (this.#options.requireValidGuess && regionsOf(guess).some(region => region.size !== region.value)) {
      throw new InvalidGuessError('每个同数字四连通块的格数必须等于该数字。', 'INVALID_REGIONS');
    }
    const key = encode(guess);
    const before = this.#candidates.length;
    const eligible = before > 1 ? this.#candidates.filter(entry => entry.key !== key) : this.#candidates;
    const probabilities = softmax(eligible.map(entry => entry.score), this.#options.temperature);
    const draw = this.#nextRandom();
    let cumulative = 0;
    let sampled = eligible[eligible.length - 1];
    for (let i = 0; i < eligible.length; i++) {
      cumulative += probabilities[i];
      if (draw < cumulative) { sampled = eligible[i]; break; }
    }
    const pattern = patternFor(key, sampled.key, this.#options.feedbackMode);
    this.#candidates = this.#candidates.filter(entry => patternFor(key, entry.key, this.#options.feedbackMode) === pattern);
    this.#won = pattern === WIN_PATTERN;
    const record = {
      turn: this.#history.length + 1,
      guess,
      pattern,
      feedback: [...pattern].map(char => COLORS[char]),
      candidatesBefore: before,
      candidatesAfter: this.#candidates.length,
      eliminated: before - this.#candidates.length,
      forcedBeforeGuess: before === 1,
      status: this.#won ? 'won' : 'playing',
    };
    this.#history.push(record);
    return copyRecord(record);
  }

  getState() {
    return {
      boardSize: BOARD_SIZE,
      options: { ...this.#options },
      turn: this.#history.length,
      initialCandidateCount: boardEntries().length,
      candidateCount: this.#candidates.length,
      isUnique: this.#candidates.length === 1,
      status: this.#won ? 'won' : 'playing',
      answer: this.#won ? decode(this.#candidates[0].key) : null,
      history: this.#history.map(copyRecord),
    };
  }

  getCandidates() { return this.#candidates.map(entry => decode(entry.key)); }

  reset() {
    this.#history = [];
    this.#won = false;
    this.#candidates = boardEntries().slice();
    this.#randomState = this.#options.seed;
    return this.getState();
  }

  static replay(guesses, options = {}) {
    if (!Array.isArray(guesses)) throw new TypeError('guesses must be an array.');
    const game = new AdaptiveFillomino4x4(options);
    for (const guess of guesses) game.submit(guess);
    return game;
  }
}
