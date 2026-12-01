
<!-- graphyard -->
## Mainworks coordination

This repository uses Mainworks for ownership and delivery gates; ignored
`.graphyard/connection.json` names the control plane and the machine-specific
CLI and connection settings. Never put credentials in AGENTS.md or Git.

Before editing, claim an authorized work item and use its assigned worktree.
Never weaken requirements, and never use an operator/producer token for
implementation or proof. Act without asking, and record blockers with the CLI.
Submit with `complete GY-N EPOCH --head SHA`; make `complete` your last action.
For any procedure, run `node $MAINWORKS_CLI guide TOPIC`
(worker: claim, sync, complete, park, blocked; reviewer: review; producer: proof; `guide` alone lists the rest).
<!-- /graphyard -->
