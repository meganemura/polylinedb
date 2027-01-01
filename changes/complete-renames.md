## People

- Skip rename percentages when some candidates lack a verdict or the failure count is unknown.

## Agents

- Match everything_on against renamable_tests before import. Set rename.callFlags to the exact ordered flags for the test-inclusive call list separately from rename.scarpFlags. Keep the candidate count, fixed names and zero failures in the evidence.
