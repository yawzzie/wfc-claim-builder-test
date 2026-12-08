# Flow test site

This is the **test place** for Flow (the WFC expense claim and leave tool). It is not the real site.

- Real site: https://zzllchen.github.io/wfc-claim-builder/ (repo `zzllchen/wfc-claim-builder`)
- Test site: https://yawzzie.github.io/wfc-claim-builder-test/

The test site is a different web address, so it has its own browser storage and can never touch anyone's unfinished claims on the real site. When a branch is published here, the real claims inbox and the Google login are switched off, a TEST banner is shown, and the app is named "TEST Flow".

`main` in this repo holds only this page and the publish workflow. Code to test goes in other branches.

## Put a branch on the test site

```
git push test <branch>
gh workflow run deploy-test.yml --repo yawzzie/wfc-claim-builder-test -f ref=<branch>
```

It runs every test first. If one fails, nothing is published. After about a minute the banner shows the branch and the commit that is on the site.

The steps from test to real site are in `RELEASING.md` in the real repo.
