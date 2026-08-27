import mongoose from "mongoose";

// One row per player per completed match. Keeping it flat (not aggregated)
// so we can compute all-time leaderboards, per-room history, etc. later
// without re-modeling anything.
const leaderboardEntrySchema = new mongoose.Schema(
  {
    roomCode: { type: String, required: true, index: true },
    playerName: { type: String, required: true, index: true },
    score: { type: Number, required: true, default: 0 },
    wordsGuessedCorrectly: { type: Number, required: true, default: 0 },
    roundsDrawn: { type: Number, required: true, default: 0 },
    placement: { type: Number }, // 1st, 2nd, 3rd... in that match
    playedAt: { type: Date, default: Date.now }
  },
  { timestamps: true }
);

export default mongoose.model("LeaderboardEntry", leaderboardEntrySchema);
