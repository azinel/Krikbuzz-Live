import mongoose from 'mongoose';

const teamSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Team name is required'],
      trim: true,
      maxlength: [100, 'Team name must be at most 100 characters'],
    },
    shortName: {
      type: String,
      required: [true, 'Team short name is required'],
      trim: true,
      uppercase: true,
      minlength: [2, 'Team short name must be at least 2 characters'],
      maxlength: [5, 'Team short name must be at most 5 characters'],
    },
  },
  { _id: false }
);

const scoreboardSchema = new mongoose.Schema(
  {
    battingTeam: {
      type: String,
      trim: true,
      default: '',
    },
    bowlingTeam: {
      type: String,
      trim: true,
      default: '',
    },
    runs: {
      type: Number,
      default: 0,
      min: [0, 'Runs cannot be negative'],
    },
    wickets: {
      type: Number,
      default: 0,
      min: [0, 'Wickets cannot be negative'],
      max: [10, 'Wickets cannot exceed 10'],
    },
    overs: {
      type: Number,
      default: 0,
      min: [0, 'Overs cannot be negative'],
    },
    balls: {
      type: Number,
      default: 0,
      min: [0, 'Balls cannot be negative'],
      max: [5, 'Balls in the current over must be between 0 and 5'],
    },
    target: {
      type: Number,
      default: null,
      min: [1, 'Target must be at least 1'],
    },
    lastSeq: {
      type: Number,
      default: 0,
      min: [0, 'lastSeq cannot be negative'],
    },
    result: {
      type: String,
      trim: true,
      default: '',
      maxlength: [200, 'Result must be at most 200 characters'],
    },
  },
  { _id: false }
);

const matchSchema = new mongoose.Schema(
  {
    matchId: {
      type: String,
      required: [true, 'matchId is required'],
      unique: true,
      trim: true,
      lowercase: true,
      minlength: [1, 'matchId cannot be empty'],
      maxlength: [64, 'matchId must be at most 64 characters'],
      match: [
        /^[a-z0-9-]+$/,
        'matchId may only contain lowercase letters, numbers, and hyphens',
      ],
    },
    title: {
      type: String,
      trim: true,
      default: '',
      maxlength: [150, 'Title must be at most 150 characters'],
    },
    teams: {
      home: {
        type: teamSchema,
        required: [true, 'Home team is required'],
      },
      away: {
        type: teamSchema,
        required: [true, 'Away team is required'],
      },
    },
    status: {
      type: String,
      enum: {
        values: ['upcoming', 'live', 'innings_break', 'completed', 'abandoned'],
        message: 'Invalid match status',
      },
      default: 'upcoming',
      required: true,
      index: true,
    },
    format: {
      type: String,
      enum: {
        values: ['T20', 'ODI', 'TEST'],
        message: 'Invalid match format',
      },
      default: 'T20',
      required: true,
    },
    totalOvers: {
      type: Number,
      default: 20,
      min: [1, 'totalOvers must be at least 1'],
      max: [90, 'totalOvers cannot exceed 90'],
    },
    currentInnings: {
      type: Number,
      default: 1,
      min: [1, 'currentInnings must be at least 1'],
      max: [4, 'currentInnings cannot exceed 4'],
    },
    cycleStartSeq: {
      type: Number,
      default: 0,
      min: [0, 'cycleStartSeq cannot be negative'],
    },
    scoreboard: {
      type: scoreboardSchema,
      default: () => ({}),
    },
    startedAt: {
      type: Date,
      default: null,
    },
    completedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        delete ret.__v;
        return ret;
      },
    },
  }
);

const Match = mongoose.model('Match', matchSchema);

export default Match;
