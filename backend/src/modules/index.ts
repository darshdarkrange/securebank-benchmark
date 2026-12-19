import type { ModuleDef } from '../core/module.js';
import { module as auth } from './auth/index.js';
import { module as accounts } from './accounts/index.js';
import { module as payments } from './payments/index.js';
import { module as cards } from './cards/index.js';
import { module as kyc } from './kyc/index.js';
import { module as admin } from './admin/index.js';
import { module as delegation } from './delegation/index.js';

export const moduleDefs: ModuleDef[] = [auth, accounts, delegation, payments, cards, kyc, admin];
