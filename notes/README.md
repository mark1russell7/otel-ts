# Patches that wait

This folder holds changes that are ready, but that are not active. They change files in `.github/workflows`. A person with access to these files applies them.

Apply a patch from the root of the repository:

```sh
git apply --3way notes/measure-memory.patch
```

| Patch | What it does |
| --- | --- |
| `measure-memory.patch` | It corrects the comment above the limits of the memory gate. The limits do not change. |

Remove a patch from this folder in the change that applies it. The last change removes the folder.

## The limits of the memory gate

The bench children read the heap with rigor-bench 0.5.5. The limits in `measure-memory.yml` came from an older harness, so the gate fails until they change. New limits need five runs or more on one set of engines.

Four runs have the engines of this change: 51754687451, 51754783266, 51759338326 and 51759368373. Their 20 jobs read a context heap of 2280400 to 2280736 bytes. Run 51738647824 does not count, because it has rigor-bench 0.5.4. Its heap is 2281160 bytes.

One more run of `measure-memory.yml` is necessary, with the same engines. Then put the artifacts of the five runs in one folder, and start `node bench/memory.ts verdict <folder>` with no limits. It prints the limits, their runs and the stamp.

The printed stamp comes from the lock file of the checkout, not from the runs. Compare the lock file of each run before you use its records.
