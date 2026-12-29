# Iolaus Worktrees

Worktrees lists the main and linked checkouts of repositories in a Home Repo. Checkout identity, local changes, commit history and Iolaus assignments are independent.

## Checkout and history

**Root worktree (`@root`)**:
The repository’s main checkout, regardless of which branch it currently has checked out. A linked worktree is any additional checkout of the same repository.
_Avoid_: Production checkout, root branch

**Production reference**:
The locally known `origin/<production branch>` used for comparison. The branch is configured or inferred from the origin default; this reference is neither a live remote query nor proof of deployment.

**Ahead / behind**:
Counts of commits exclusive to the worktree’s HEAD and exclusive to the **production reference**, respectively. Both counts can be positive; unavailable comparisons are not zero.

**HEAD included**:
The current HEAD is the same commit as, or an ancestor of, the **production reference**. This says nothing about PR status, deployment or **local changes**.
_Avoid_: PR merged, shipped, safe to delete

**Local changes**:
Uncommitted file changes, including staged, unstaged and non-ignored untracked files. One status entry counts once even if it has both staged and unstaged changes; a rename is one entry.
_Avoid_: Dirty commits, unsaved edits

## Assignments and readiness

**Workspace Project**:
A business outcome shared across sessions and repositories in one workspace. A project is neither the host's checkout identity nor a single plan or execution.

**Focus**:
A workspace-wide suggestion for sessions without a project. Focus does not confer membership, access or a routing decision.

**Delivery target**:
The project's selected linked checkout for one repository. A worker's temporary branch is not a second delivery target.

**Writer claim**:
A session's exclusive reservation of a delivery checkout for coordinated editing. A claim is not a Git lock or proof of a clean checkout.

**Task binding**:
An association between a named Iolaus task and a checkout. The task name is an identifier, not an alert or completion status.

**Worktree set**:
A named group of worktrees coordinated for one task across repositories. Membership is distinct from a **task binding** and can remain after unbinding.

**Plan claim**:
A reservation of a checkout by a preparing or active execution plan. A claim is not a persistent binding or a Git worktree lock.

**Bound**:
The filter for entries with a task, session or plan binding, a **plan claim**, or active **worktree set** membership. Stale binding entries are included so they can be inspected.

**Worktrunk ready**:
The repository has Worktrunk available, its effective mode enabled and a `.worktreeinclude` file. Readiness does not mean that files have already been copied or hooks have run.
