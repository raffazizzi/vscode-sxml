# Using AI tools to contribute to Scholarly XML

NB this policy is forked from the [AI Policy for Calico at 60441ab](https://github.com/projectcalico/calico/blob/60441ab5b1b9184cc57e40097c1438887cc22e6c/AI_POLICY.md).

AI tools are welcome here. Plenty of us use them. This policy sets the floor for using them on contributions to this repository - code, docs, issues, and reviews alike. It is deliberately short, and it borrows heavily from the Kubernetes project's [approach to the same problem](https://kubernetes.io/blog/2026/06/26/open-source-maintainership-in-the-age-of-ai/).

## You are responsible for your change

The person who opens a pull request owns every line in it, whether they typed it or an agent did. "That's what the AI generated" is not an answer to review feedback.

## Say when AI helped

Note it in the PR description. One line is enough:

> This PR was written in part with the assistance of generative AI.

Don't credit AI tools as commit co-authors (`Co-Authored-By:`, `Assisted-By:`, and similar trailers). By contributing, you agree to release your work under this project's MIT license. Only a person can agree to that, so only people should be listed as authors.

## Reviews happen between humans

Reviewers are here to talk to you, not to your agent. You need to be able to explain what your change does and why, in your own words. If you can't, expect the reviewer to close the PR.

Using an agent to help draft a reply is fine. So is letting it post a short reply that points at the fix, like "Done in abc1234", which tells the reviewer it's addressed and leaves a record for whoever picks the PR up later. Handing over the discussion is not: explanations, pushback, and questions come from you.

## Understand it before you push

Working code isn't the bar: you must understand the code that you submit. Before you open the PR:

- read the whole diff yourself, including the parts you didn't write
- run the tests that cover the change, and add tests for new behavior
- check that the change fits the design docs for the components it touches, and update them if it doesn't
