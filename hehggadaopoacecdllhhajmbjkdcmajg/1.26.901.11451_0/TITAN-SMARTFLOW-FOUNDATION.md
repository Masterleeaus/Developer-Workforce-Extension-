# Titan SmartFlow foundation

The v4 workforce runtime keeps the existing Mission Control and Next-compatible Live Chat path as the execution owner. SmartFlow adds a small durable contract around each mission; it is not a second scheduler or model provider.

## Contract

- Mission identity, type, objective, constraints, permissions, capabilities and resources remain in the normalized mission contract.
- `smartFlow.state` exposes canonical `queued`, `processing`, `processed`, `approved`, `continuation`, `uncertain`, `needs-person`, `blocked`, `complete`, `verified`, `cancelled` and `superseded` states.
- Evidence for a durable action is monotonic: `requested` → `attempted` → `observed` → `verified`.
- Unknown external outcomes use `OUTCOME_UNCERTAIN`, disarm the workforce and require reconciliation before consequential work resumes.
- Checkpoints and continuation data are stored in `state.missionCheckpoints` and are returned by the `missionResume` runtime command.
- Generic role bindings are provider-independent: person (`+1`), companion (`0`), adversary (`-1`) and judge (`J`).

## Runtime commands

The background owner exposes `missionEvidence`, `missionOutcomeUncertain`, `missionRole`, `missionSmartFlowState`, `missionCheckpoint` and `missionResume`. The side-panel facade exposes the corresponding `missions` methods.

## Migration and rollback

Existing missions without SmartFlow data are normalized to `task` / `queued` on load. Existing mission statuses, conversation identity locks, send-ledger recovery and Live Chat scheduling remain authoritative. To roll back this slice, deploy the prior extension package; unknown SmartFlow fields are inert and can be ignored by older code. Do not resume a mission after rollback until any `OUTCOME_UNCERTAIN` send-ledger entries have been reconciled.

