# Run the tests before you open a pull request

Every tone has a test that states its exact wording. Add one for the tone you
are adding, then run them all:

::: test-result
command: node --test
passed: 2
failed: 0

The two tests in `src/index.test.ts`, before any change.
:::

A reader who only uses the library never sees this page in their chapter list.
It is one step back to [sending a greeting](../index.md) when you want to see
your change as they will.
