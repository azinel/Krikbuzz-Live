import mongoose from 'mongoose';

// Tracks dispatched wicket push events across backend instances to guarantee
// one wicket (matchId, seq) never triggers duplicate Web Push fanouts.
const wicketEventSchema = new mongoose.Schema(
  {
    matchId: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
    },
    seq: {
      type: Number,
      required: true,
      min: 1,
    },
    claimedBy: {
      type: String,
      default: '',
    },
    createdAt: {
      type: Date,
      default: Date.now,
      expires: 60 * 60 * 24 * 7, // Retain for 7 days.
    },
  },
  {
    versionKey: false,
  }
);

wicketEventSchema.index({ matchId: 1, seq: 1 }, { unique: true });

const WicketEvent = mongoose.model('WicketEvent', wicketEventSchema);

export default WicketEvent;
