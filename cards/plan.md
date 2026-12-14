# PLAN
Reuse a valid plan with its planner identity. Otherwise send planner.md, the request, relevant decisions, source and constraints to the strong planner. Include starting observations only where they affect a choice or protect behavior. On revision include the failed assumption, evidence and decisions that survive.

Give the planner the --help schema and a new path under cheapgpt/ for this plan. Permit only that write. On read-only hosts save the returned JSON unchanged. Inspect the file against the request and authorize the probe before submitting the same file with plan '@cheapgpt/plan.json' ACTOR (use the assigned path and actual identity). Ask about material unresolved trade-offs. Continue to LOOP.
