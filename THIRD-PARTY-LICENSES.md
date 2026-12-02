# Third-party components and license notices

This project is licensed under [MIT-0](LICENSE). Third-party components retain
their respective licenses and notices.

## Dependencies installed or downloaded during builds

Dependency versions are recorded in the lockfiles. Each distribution provides
its applicable license and NOTICE files.

| Component | Version basis | License information |
| --- | --- | --- |
| Next.js, React, SWR and supporting npm packages | npm lockfiles | Primarily MIT; inspect each package |
| AWS SDK for JavaScript, AWS CDK | npm lockfiles | Primarily Apache-2.0 |
| Sharp and platform image-processing binaries | `sharp@0.35.5`, platform packages in lockfile | Apache-2.0; libvips/platform bundles also declare LGPL-3.0-or-later and other licenses |
| Lightning CSS and axe-core | npm lockfiles | MPL-2.0 declarations |
| caniuse-lite data | npm lockfiles | CC-BY-4.0 declarations |
| Python application dependencies | `api/uv.lock` | MIT, Apache-2.0, BSD, PSF and other distribution-specific terms |
| certifi | API installed metadata and LICENSE | MPL-2.0 |
| Container OS packages | Base image digests and package managers | Package-specific licenses and distribution notices |

Preserve distribution-provided LICENSE, COPYING and NOTICE files when packaging
dependencies. Where a binary or combined work triggers additional obligations,
evaluate source availability, modifications and relinking requirements for that
actual artifact.
