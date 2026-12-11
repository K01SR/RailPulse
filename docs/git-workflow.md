# Git workflow for Sentinel

Run these commands from the RailPulse directory. A commit saves the staged changes locally. A branch lets you make changes separately from `main`. A push sends your commits to GitHub once you have connected a remote.

## See what changed

```sh
git status -sb
git diff
git log --oneline --graph --decorate --all
git show HEAD
```

`git diff` shows unstaged edits. `git diff --staged` shows what the next commit will include. Add individual files or use `git add -p` to stage selected parts of a file.

## Save a feature

```sh
git switch main
git switch -c feature/your-change
# Edit the files, then verify and review your changes.
npm test
npm run build
git add path/to/changed-file
git diff --staged
git commit -m "feat: describe the behavior you added"
```

Use one focused commit for each change you can explain and review on its own. To unstage a file while keeping its edits, use `git restore --staged path/to/file`.

## Connect GitHub and publish

Create an empty GitHub repository with your chosen visibility. Copy its URL and replace `YOUR_ACCOUNT` and `YOUR_REPO` below. The repository needs an authenticated GitHub connection to push.

```sh
git remote add origin https://github.com/YOUR_ACCOUNT/YOUR_REPO.git
git remote -v
git push -u origin main
git push origin v0.1.0
```

Add `origin` once. For later feature branches, use `git push -u origin feature/your-change` and open a pull request into `main`. Once it is merged, update your local copy with `git switch main` and `git pull --ff-only`.

Use `git revert COMMIT_HASH` to undo a published change with a new commit. To examine the prototype version on its own branch, use `git switch -c inspect-v0.1.0 v0.1.0`.
