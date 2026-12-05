import { dispatch } from './dispatch.ts';

const refused = await dispatch(process.argv.slice(2));
if (refused !== null) {
    process.exitCode = refused;
}
