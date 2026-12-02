---
description: Inspect a pinned human checkpoint and submitted feedback
---
# Inspect the human boundary

Input: $ARGUMENTS

Use workflow_operation status/inspect on the retained run handle. Read the exact
review request and pinned members through the configured review/document API.
Discover immutable responses with bounded pagination at one fixed snapshot. A
saved draft, agent-generated comment, checked reading-progress mark, or successful
CI run is not a human clarification answer.

Keep request, form, artifact and response revision references. Preserve all choice
and question notes, additional_notes, next_instruction, comments and submission
intent. Report whether the human has submitted the expected form; never turn a
note into a selected option. Inspect uncertain effects before any continuation.
