//! Vellum token: a confidential wrapper around one Stellar token.
//!
//! This is OpenZeppelin's confidential token with no hooks: no admin, no
//! freeze, no clawback. Nobody can stop an account or seize a balance. The
//! only party that can see into an account is the viewer that account chose
//! when it registered, looked up in the registry given at construction.
#![no_std]

use soroban_sdk::{contract, contractimpl, Address, Bytes, Env};
use stellar_confidential::{
    storage as confidential, ConfidentialAccount, ConfidentialToken, NoHooks, SpenderDelegation,
};

#[contract]
pub struct VellumToken;

#[contractimpl]
impl VellumToken {
    /// Bind the token to the asset it wraps, the proof verifier and the
    /// viewer registry. None of the three can be changed afterwards.
    pub fn __constructor(e: &Env, underlying_asset: Address, verifier: Address, registry: Address) {
        confidential::set_underlying_asset(e, &underlying_asset);
        confidential::set_verifier(e, &verifier);
        confidential::set_auditor(e, &registry);
        confidential::set_address_as_field_element(e);
    }
}

#[contractimpl(contracttrait)]
impl ConfidentialToken for VellumToken {
    type Hooks = NoHooks;
}

#[cfg(test)]
mod test;
