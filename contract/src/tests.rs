use super::*;
use near_sdk::mock::MockAction;
use near_sdk::test_utils::{get_created_receipts, get_logs, VMContextBuilder};
use near_sdk::{testing_env, PromiseResult, RuntimeFeesConfig};

const RULES: &str = r#"{"version":1,"endpoint":"https://cloud-api.near.ai/v1/chat/completions"}"#;
const CONFIG: &str = r#"{"version":1,"model":"z-ai/glm-5.3-flash","system_prompt":"Triage."}"#;
const TEST_SET_SHA: &str = "1b1730710c80057615229d18513308fc0fa3130b8ac281da54d399522ef5b17a";
const EVALUATOR_SHA: &str = "5d3d89ae29b70ee2ddc6e3645bd6239974950a70f2fc0b516ae850907a2fa430";
/// Block time in the tests, and the deadline challenges are opened with.
const NOW: u64 = 1_800_000_000_000_000_000;
const CLOSES_AT: u64 = NOW + 3_600_000_000_000;

fn account(name: &str) -> AccountId {
    name.parse().unwrap()
}

fn context(predecessor: &str) -> VMContextBuilder {
    let mut builder = VMContextBuilder::new();
    builder
        .current_account_id(account("challenge.bakeoff.testnet"))
        .predecessor_account_id(account(predecessor))
        .signer_account_id(account(predecessor))
        .attached_deposit(NearToken::from_millinear(35))
        .prepaid_gas(Gas::from_tgas(300))
        .block_timestamp(NOW);
    builder
}

/// A call that runs at `time`, by `predecessor`, with `deposit` attached.
fn call_at(predecessor: &str, time: u64, deposit: NearToken) {
    let mut ctx = context(predecessor);
    ctx.block_timestamp(time).attached_deposit(deposit);
    testing_env!(ctx.build());
}

/// A callback that runs at `time` and sees `result` from the promise it follows.
fn callback_at(time: u64, result: PromiseResult) {
    let mut ctx = context("challenge.bakeoff.testnet");
    ctx.block_timestamp(time)
        .attached_deposit(NearToken::from_yoctonear(0));
    testing_env!(
        ctx.build(),
        near_sdk::test_vm_config(),
        RuntimeFeesConfig::test(),
        Default::default(),
        vec![result]
    );
}

/// Transfers the last call created, as (receiver, amount).
fn transfers() -> Vec<(AccountId, NearToken)> {
    get_created_receipts()
        .into_iter()
        .flat_map(|r| {
            let receiver = r.receiver_id.clone();
            r.actions.into_iter().filter_map(move |a| match a {
                MockAction::Transfer { deposit, .. } => Some((receiver.clone(), deposit)),
                _ => None,
            })
        })
        .collect()
}

/// Function calls the last call created, as (receiver, method, deposit, arguments).
fn function_calls() -> Vec<(AccountId, String, NearToken, serde_json::Value)> {
    get_created_receipts()
        .into_iter()
        .flat_map(|r| {
            let receiver = r.receiver_id.clone();
            r.actions.into_iter().filter_map(move |a| match a {
                MockAction::FunctionCallWeight {
                    method_name,
                    args,
                    attached_deposit,
                    ..
                } => Some((
                    receiver.clone(),
                    String::from_utf8(method_name).unwrap(),
                    attached_deposit,
                    serde_json::from_slice(&args).unwrap_or(serde_json::Value::Null),
                )),
                _ => None,
            })
        })
        .collect()
}

fn near(amount: u128) -> NearToken {
    NearToken::from_near(amount)
}

/// A draft funded with `bounty` NEAR, then opened until `CLOSES_AT`.
fn open_challenge(bounty: u128) -> Contract {
    let mut contract = new_contract();
    if bounty > 0 {
        call_at("owner.testnet", NOW, near(bounty));
        contract.fund();
    }
    call_at("owner.testnet", NOW, NearToken::from_yoctonear(0));
    contract.open(U64(CLOSES_AT));
    contract
}

fn submit_at(contract: &mut Contract, submitter: &str, time: u64) -> u32 {
    call_at(submitter, time, NearToken::from_millinear(35));
    let _ = contract.submit(CONFIG.into(), None);
    contract.get_challenge().evaluations - 1
}

fn passing_verdict() -> String {
    verdict(
        true,
        &[],
        &sha256_hex(RULES.as_bytes()),
        &sha256_hex(CONFIG.as_bytes()),
        TEST_SET_SHA,
    )
}

fn failing_verdict() -> String {
    verdict(
        false,
        &["gate_accuracy"],
        &sha256_hex(RULES.as_bytes()),
        &sha256_hex(CONFIG.as_bytes()),
        TEST_SET_SHA,
    )
}

fn settle_at(contract: &mut Contract, id: u32, time: u64, verdict: &str) -> EvaluationStatus {
    callback_at(time, PromiseResult::Successful(verdict.as_bytes().to_vec()));
    contract.on_evaluation_result(id)
}

fn new_contract() -> Contract {
    new_contract_with(None)
}

fn new_contract_with(intents: Option<IntentsRoute>) -> Contract {
    new_contract_full(intents, None)
}

fn new_contract_full(intents: Option<IntentsRoute>, service_fee: Option<ServiceFee>) -> Contract {
    deploy(intents, service_fee, None)
}

fn deploy(
    intents: Option<IntentsRoute>,
    service_fee: Option<ServiceFee>,
    bearer: Option<AccountId>,
) -> Contract {
    testing_env!(context("owner.testnet").build());
    Contract::new(
        account("owner.testnet"),
        account("outlayer.testnet"),
        EvaluatorBuild {
            url: "https://test.fastfs.io/owner.testnet/outlayer.testnet/evaluator.wasm".into(),
            sha256: EVALUATOR_SHA.into(),
        },
        SecretsLocation {
            profile: "bakeoff".into(),
            owner: account("owner.testnet"),
        },
        RULES.into(),
        TEST_SET_SHA.into(),
        intents,
        service_fee,
        bearer,
    )
}

fn verdict(passed: bool, reasons: &[&str], rules: &str, config: &str, test_set: &str) -> String {
    json!({
        "version": 1,
        "passed": passed,
        "reasons": reasons,
        "metrics": {"tickets": 16, "completed": 16, "accuracy_bp": 10000},
        "rules_sha256": rules,
        "config_sha256": config,
        "test_set_sha256": test_set,
    })
    .to_string()
}

fn settle(contract: &mut Contract, id: u32, result: PromiseResult) -> EvaluationStatus {
    testing_env!(
        context("challenge.bakeoff.testnet").build(),
        near_sdk::test_vm_config(),
        RuntimeFeesConfig::test(),
        Default::default(),
        vec![result]
    );
    contract.on_evaluation_result(id)
}

#[test]
fn owner_is_the_named_sponsor_even_when_the_contract_initialises_itself() {
    // near-cli's deploy-with-init signs `new` as the contract account.
    testing_env!(context("challenge.bakeoff.testnet").build());
    let contract = Contract::new(
        account("owner.testnet"),
        account("outlayer.testnet"),
        EvaluatorBuild {
            url: "https://x".into(),
            sha256: EVALUATOR_SHA.into(),
        },
        SecretsLocation {
            profile: "bakeoff".into(),
            owner: account("owner.testnet"),
        },
        RULES.into(),
        TEST_SET_SHA.into(),
        None,
        None,
        None,
    );
    assert_eq!(contract.get_challenge().owner, account("owner.testnet"));
}

#[test]
fn new_challenge_is_a_draft_with_hashed_rules() {
    let contract = new_contract();
    let view = contract.get_challenge();
    assert_eq!(view.status, ChallengeStatus::Draft);
    assert_eq!(view.owner, account("owner.testnet"));
    assert_eq!(view.rules_sha256, sha256_hex(RULES.as_bytes()));
    assert_eq!(view.evaluations, 0);
}

#[test]
fn sha256_hex_matches_known_vector() {
    testing_env!(context("owner.testnet").build());
    assert_eq!(
        sha256_hex(b"abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
}

#[test]
#[should_panic(expected = "must be 64 lowercase hex characters")]
fn rejects_malformed_commitments() {
    testing_env!(context("owner.testnet").build());
    Contract::new(
        account("owner.testnet"),
        account("outlayer.testnet"),
        EvaluatorBuild {
            url: "https://x".into(),
            sha256: "ABC".into(),
        },
        SecretsLocation {
            profile: "bakeoff".into(),
            owner: account("owner.testnet"),
        },
        RULES.into(),
        TEST_SET_SHA.into(),
        None,
        None,
        None,
    );
}

#[test]
fn owner_can_trial_a_draft_and_the_request_is_recorded() {
    let mut contract = new_contract();
    testing_env!(context("owner.testnet").build());
    let _ = contract.submit(CONFIG.into(), None);

    let evaluation = contract.get_evaluation(0).unwrap().evaluation;
    assert_eq!(evaluation.status, EvaluationStatus::Pending);
    assert_eq!(evaluation.submitter, account("owner.testnet"));
    assert_eq!(evaluation.config_sha256, sha256_hex(CONFIG.as_bytes()));
    assert!(get_logs()
        .iter()
        .any(|log| log.contains("\"event\":\"evaluation_requested\"")));
}

#[test]
#[should_panic(expected = "challenge is not open for submissions")]
fn others_cannot_submit_to_a_draft() {
    let mut contract = new_contract();
    testing_env!(context("contributor.testnet").build());
    let _ = contract.submit(CONFIG.into(), None);
}

#[test]
fn anyone_can_submit_once_open() {
    let mut contract = new_contract();
    testing_env!(context("owner.testnet").build());
    contract.open(U64(CLOSES_AT));
    testing_env!(context("contributor.testnet").build());
    let _ = contract.submit(CONFIG.into(), None);
    assert_eq!(
        contract.get_evaluation(0).unwrap().evaluation.submitter,
        account("contributor.testnet")
    );
}

#[test]
#[should_panic(expected = "attach at least 0.035 NEAR")]
fn submission_requires_the_execution_deposit_and_record_fee() {
    let mut contract = new_contract();
    let mut ctx = context("owner.testnet");
    // Enough for OutLayer alone, not for the record as well.
    ctx.attached_deposit(NearToken::from_millinear(30));
    testing_env!(ctx.build());
    let _ = contract.submit(CONFIG.into(), None);
}

#[test]
#[should_panic(expected = "attach at least 220 Tgas")]
fn submission_requires_enough_gas() {
    let mut contract = new_contract();
    let mut ctx = context("owner.testnet");
    ctx.prepaid_gas(Gas::from_tgas(210));
    testing_env!(ctx.build());
    let _ = contract.submit(CONFIG.into(), None);
}

#[test]
#[should_panic(expected = "config_json exceeds 16 KiB")]
fn submission_size_is_bounded() {
    let mut contract = new_contract();
    testing_env!(context("owner.testnet").build());
    let _ = contract.submit("x".repeat(MAX_CONFIG_BYTES + 1), None);
}

#[test]
fn matching_passing_verdict_is_recorded_as_passed() {
    let mut contract = new_contract();
    testing_env!(context("owner.testnet").build());
    let _ = contract.submit(CONFIG.into(), None);

    let raw = verdict(
        true,
        &[],
        &sha256_hex(RULES.as_bytes()),
        &sha256_hex(CONFIG.as_bytes()),
        TEST_SET_SHA,
    );
    let status = settle(
        &mut contract,
        0,
        PromiseResult::Successful(raw.clone().into_bytes()),
    );

    assert_eq!(status, EvaluationStatus::Passed);
    let evaluation = contract.get_evaluation(0).unwrap().evaluation;
    assert_eq!(evaluation.verdict.as_deref(), Some(raw.as_str()));
    assert!(evaluation.settled_at.is_some());
    assert!(get_logs()
        .iter()
        .any(|log| log.contains("\"event\":\"evaluation_settled\"")));
}

#[test]
fn failing_verdict_keeps_the_evaluator_reasons() {
    let mut contract = new_contract();
    testing_env!(context("owner.testnet").build());
    let _ = contract.submit(CONFIG.into(), None);

    let raw = verdict(
        false,
        &["gate_accuracy", "gate_cost"],
        &sha256_hex(RULES.as_bytes()),
        &sha256_hex(CONFIG.as_bytes()),
        TEST_SET_SHA,
    );
    assert_eq!(
        settle(
            &mut contract,
            0,
            PromiseResult::Successful(raw.into_bytes())
        ),
        EvaluationStatus::Failed
    );
    assert_eq!(
        contract.get_evaluation(0).unwrap().evaluation.reasons,
        ["gate_accuracy", "gate_cost"]
    );
}

#[test]
#[should_panic(expected = "evaluation already settled")]
fn an_evaluation_settles_once() {
    let mut contract = new_contract();
    testing_env!(context("owner.testnet").build());
    let _ = contract.submit(CONFIG.into(), None);
    settle(&mut contract, 0, PromiseResult::Failed);
    settle(&mut contract, 0, PromiseResult::Failed);
}

#[test]
fn judge_rejects_results_that_do_not_match_the_commitments() {
    testing_env!(context("owner.testnet").build());
    let rules = sha256_hex(RULES.as_bytes());
    let config = sha256_hex(CONFIG.as_bytes());
    let other = "0".repeat(64);
    let judge = |output: OutlayerResult| judge_output(&output, &rules, &config, TEST_SET_SHA);
    let returned = |bytes: Vec<u8>| OutlayerResult::Returned(bytes);

    let cases: Vec<(OutlayerResult, &str)> = vec![
        (OutlayerResult::CallFailed, "outlayer_call_failed"),
        (OutlayerResult::TooLarge, "verdict_too_large"),
        (returned(b"null".to_vec()), "execution_failed"),
        (returned(Vec::new()), "execution_failed"),
        (returned(b"{\"passed\":true}".to_vec()), "verdict_malformed"),
        (
            returned(verdict(true, &[], &other, &config, TEST_SET_SHA).into_bytes()),
            "rules_mismatch",
        ),
        (
            returned(verdict(true, &[], &rules, &other, TEST_SET_SHA).into_bytes()),
            "config_mismatch",
        ),
        (
            returned(verdict(true, &[], &rules, &config, "").into_bytes()),
            "test_set_mismatch",
        ),
    ];
    for (output, expected) in cases {
        let (status, reasons, _) = judge(output);
        assert_eq!(status, EvaluationStatus::Rejected, "{expected}");
        assert_eq!(reasons, [expected]);
    }
}

#[test]
#[should_panic(expected = "commitments are frozen once a challenge opens")]
fn opening_freezes_commitments() {
    let mut contract = new_contract();
    testing_env!(context("owner.testnet").build());
    contract.open(U64(CLOSES_AT));
    contract.set_rules("{}".into());
}

#[test]
fn draft_commitments_can_be_updated_by_the_owner() {
    let mut contract = new_contract();
    testing_env!(context("owner.testnet").build());
    let replacement = EvaluatorBuild {
        url: "https://example.com/e.wasm".into(),
        sha256: "f".repeat(64),
    };
    contract.set_evaluator(replacement.clone());
    contract.set_rules("{\"version\":1}".into());
    assert_eq!(contract.get_challenge().evaluator, replacement);
    assert_eq!(
        contract.get_challenge().rules_sha256,
        sha256_hex(b"{\"version\":1}")
    );
}

#[test]
#[should_panic(expected = "only the challenge owner may do this")]
fn only_the_owner_can_open() {
    let mut contract = new_contract();
    testing_env!(context("contributor.testnet").build());
    contract.open(U64(CLOSES_AT));
}

#[test]
fn evaluations_are_paginated() {
    let mut contract = new_contract();
    for _ in 0..5 {
        // Each submission is its own transaction with its own gas.
        testing_env!(context("owner.testnet").build());
        let _ = contract.submit(CONFIG.into(), None);
    }
    let page = contract.get_evaluations(Some(1), Some(2));
    assert_eq!(page.iter().map(|e| e.id).collect::<Vec<_>>(), [1, 2]);
    assert_eq!(contract.get_evaluations(Some(4), None).len(), 1);
    assert!(contract.get_evaluations(Some(9), None).is_empty());
}

#[test]
fn submission_keeps_the_record_fee_and_forwards_the_rest() {
    let mut contract = open_challenge(0);
    call_at("contributor.testnet", NOW, NearToken::from_millinear(50));
    let _ = contract.submit(CONFIG.into(), None);
    let forwarded: Vec<NearToken> = get_created_receipts()
        .into_iter()
        .flat_map(|r| r.actions)
        .filter_map(|a| match a {
            MockAction::FunctionCallWeight {
                method_name,
                attached_deposit,
                ..
            } if method_name == b"request_execution" => Some(attached_deposit),
            _ => None,
        })
        .collect();
    assert_eq!(forwarded, [NearToken::from_millinear(40)]);
    assert_eq!(contract.get_challenge().pending, 1);
}

#[test]
fn owner_funds_the_bounty_in_draft_and_while_open() {
    let mut contract = new_contract();
    call_at("owner.testnet", NOW, near(3));
    contract.fund();
    call_at("owner.testnet", NOW, NearToken::from_yoctonear(0));
    contract.open(U64(CLOSES_AT));
    call_at("owner.testnet", NOW, near(2));
    contract.fund();
    assert_eq!(contract.get_challenge().bounty, near(5));
    assert!(get_logs()
        .iter()
        .any(|log| log.contains("\"event\":\"bounty_funded\"")));
}

#[test]
#[should_panic(expected = "only the challenge owner may do this")]
fn only_the_owner_funds_the_bounty() {
    let mut contract = new_contract();
    call_at("contributor.testnet", NOW, near(1));
    contract.fund();
}

#[test]
#[should_panic(expected = "closes_at must be in the future")]
fn a_challenge_cannot_open_with_a_past_deadline() {
    let mut contract = new_contract();
    testing_env!(context("owner.testnet").build());
    contract.open(U64(NOW));
}

#[test]
fn the_first_eligible_pass_wins_and_is_paid_the_bounty() {
    let mut contract = open_challenge(5);
    let id = submit_at(&mut contract, "contributor.testnet", NOW);
    assert!(contract.get_evaluation(id).unwrap().evaluation.eligible);

    let status = settle_at(&mut contract, id, NOW + 1, &passing_verdict());
    assert_eq!(status, EvaluationStatus::Passed);
    let challenge = contract.get_challenge();
    assert_eq!(challenge.status, ChallengeStatus::Awarded);
    assert_eq!(challenge.bounty, NearToken::from_yoctonear(0));
    assert_eq!(challenge.pending, 0);
    assert_eq!(
        challenge.award,
        Some(Award {
            evaluation: id,
            winner: account("contributor.testnet"),
            amount: near(5),
            paid: false,
            in_flight: true,
            payout: Payout::Near,
            to_intents: NearToken::from_yoctonear(0),
            fee: NearToken::from_yoctonear(0),
            wrapped: NearToken::from_yoctonear(0),
            service_fee: NearToken::from_yoctonear(0),
            service_fee_sent: false,
        })
    );
    assert_eq!(transfers(), [(account("contributor.testnet"), near(5))]);

    callback_at(NOW + 2, PromiseResult::Successful(Vec::new()));
    contract.on_award_paid();
    let award = contract.get_challenge().award.unwrap();
    assert!(award.paid && !award.in_flight);
}

#[test]
fn owner_passes_never_win_the_bounty() {
    let mut contract = new_contract();
    call_at("owner.testnet", NOW, near(5));
    contract.fund();
    let draft_trial = submit_at(&mut contract, "owner.testnet", NOW);
    call_at("owner.testnet", NOW, NearToken::from_yoctonear(0));
    contract.open(U64(CLOSES_AT));
    let open_trial = submit_at(&mut contract, "owner.testnet", NOW);

    for id in [draft_trial, open_trial] {
        assert!(!contract.get_evaluation(id).unwrap().evaluation.eligible);
        assert_eq!(
            settle_at(&mut contract, id, NOW + 1, &passing_verdict()),
            EvaluationStatus::Passed
        );
        assert!(transfers().is_empty());
    }
    let challenge = contract.get_challenge();
    assert_eq!(challenge.status, ChallengeStatus::Open);
    assert_eq!(challenge.bounty, near(5));
    assert!(challenge.award.is_none());
}

#[test]
fn a_copied_config_loses_to_the_original_even_when_it_settles_first() {
    // Alice's config is public as soon as her submission lands. Bob submits
    // the same config, and his run happens to finish first.
    let mut contract = open_challenge(5);
    let original = submit_at(&mut contract, "alice.testnet", NOW);
    let copy = submit_at(&mut contract, "bob.testnet", NOW + 1);
    assert_eq!(
        contract
            .get_evaluation(copy)
            .unwrap()
            .evaluation
            .config_sha256,
        contract
            .get_evaluation(original)
            .unwrap()
            .evaluation
            .config_sha256
    );

    settle_at(&mut contract, copy, NOW + 2, &passing_verdict());
    assert!(transfers().is_empty());
    assert_eq!(contract.get_challenge().status, ChallengeStatus::Open);

    settle_at(&mut contract, original, NOW + 3, &passing_verdict());
    let award = contract.get_challenge().award.unwrap();
    assert_eq!(
        (award.evaluation, award.winner),
        (original, account("alice.testnet"))
    );
    assert_eq!(transfers(), [(account("alice.testnet"), near(5))]);
}

#[test]
fn an_earlier_pending_evaluation_holds_a_later_pass() {
    let mut contract = open_challenge(5);
    let earlier = submit_at(&mut contract, "alice.testnet", NOW);
    let later = submit_at(&mut contract, "bob.testnet", NOW + 1);
    assert_eq!(
        settle_at(&mut contract, later, NOW + 2, &passing_verdict()),
        EvaluationStatus::Passed
    );
    let challenge = contract.get_challenge();
    assert_eq!(challenge.status, ChallengeStatus::Open);
    assert_eq!(challenge.bounty, near(5));
    assert!(challenge.award.is_none());
    assert_eq!(challenge.next_award_check, earlier);
    assert!(transfers().is_empty());

    // Alice's run fails, so Bob's held pass is now the earliest and wins.
    settle_at(&mut contract, earlier, NOW + 3, &failing_verdict());
    let award = contract.get_challenge().award.unwrap();
    assert_eq!(
        (award.evaluation, award.winner),
        (later, account("bob.testnet"))
    );
    assert_eq!(transfers(), [(account("bob.testnet"), near(5))]);
}

#[test]
fn owner_trials_do_not_hold_the_award() {
    let mut contract = open_challenge(5);
    submit_at(&mut contract, "owner.testnet", NOW);
    let id = submit_at(&mut contract, "contributor.testnet", NOW + 1);
    settle_at(&mut contract, id, NOW + 2, &passing_verdict());
    assert_eq!(
        contract.get_challenge().award.unwrap().winner,
        account("contributor.testnet")
    );
}

#[test]
fn advance_award_continues_past_a_long_settled_queue() {
    let mut contract = open_challenge(5);
    let first = submit_at(&mut contract, "alice.testnet", NOW);
    for _ in 1..AWARD_CHECKS_PER_CALL + 10 {
        let id = submit_at(&mut contract, "bob.testnet", NOW);
        settle_at(&mut contract, id, NOW + 1, &failing_verdict());
    }
    let winner = submit_at(&mut contract, "carol.testnet", NOW);
    settle_at(&mut contract, winner, NOW + 1, &passing_verdict());
    assert!(contract.get_challenge().award.is_none());

    // The first run fails inside OutLayer. Its callback checks the first 50
    // evaluations and stops there; anyone can continue the check.
    assert_eq!(
        settle(&mut contract, first, PromiseResult::Failed),
        EvaluationStatus::Rejected
    );
    let challenge = contract.get_challenge();
    assert_eq!(challenge.next_award_check, AWARD_CHECKS_PER_CALL);
    assert!(challenge.award.is_none());

    call_at("anyone.testnet", NOW + 2, NearToken::from_yoctonear(0));
    contract.advance_award();
    let award = contract.get_challenge().award.unwrap();
    assert_eq!(
        (award.evaluation, award.winner),
        (winner, account("carol.testnet"))
    );
    assert_eq!(transfers(), [(account("carol.testnet"), near(5))]);
}

#[test]
fn a_failing_verdict_leaves_the_bounty_in_escrow() {
    let mut contract = open_challenge(5);
    let id = submit_at(&mut contract, "contributor.testnet", NOW);
    let raw = verdict(
        false,
        &["gate_cost"],
        &sha256_hex(RULES.as_bytes()),
        &sha256_hex(CONFIG.as_bytes()),
        TEST_SET_SHA,
    );
    assert_eq!(
        settle_at(&mut contract, id, NOW + 1, &raw),
        EvaluationStatus::Failed
    );
    let challenge = contract.get_challenge();
    assert_eq!(challenge.status, ChallengeStatus::Open);
    assert_eq!(challenge.bounty, near(5));
    assert!(transfers().is_empty());
}

#[test]
#[should_panic(expected = "the challenge is closed")]
fn submissions_stop_once_the_bounty_is_awarded() {
    let mut contract = open_challenge(5);
    let id = submit_at(&mut contract, "alice.testnet", NOW);
    settle_at(&mut contract, id, NOW + 1, &passing_verdict());
    submit_at(&mut contract, "bob.testnet", NOW + 2);
}

#[test]
#[should_panic(expected = "the deadline for submissions has passed")]
fn submissions_stop_at_the_deadline() {
    let mut contract = open_challenge(5);
    submit_at(&mut contract, "contributor.testnet", CLOSES_AT);
}

#[test]
fn a_submission_made_before_the_deadline_can_win_after_it() {
    let mut contract = open_challenge(5);
    let id = submit_at(&mut contract, "contributor.testnet", CLOSES_AT - 1);
    settle_at(
        &mut contract,
        id,
        CLOSES_AT + 60_000_000_000,
        &passing_verdict(),
    );
    assert_eq!(contract.get_challenge().status, ChallengeStatus::Awarded);
    assert_eq!(transfers(), [(account("contributor.testnet"), near(5))]);
}

#[test]
fn a_failed_award_payment_can_be_claimed_again() {
    let mut contract = open_challenge(5);
    let id = submit_at(&mut contract, "contributor.testnet", NOW);
    settle_at(&mut contract, id, NOW + 1, &passing_verdict());
    callback_at(NOW + 2, PromiseResult::Failed);
    contract.on_award_paid();
    let award = contract.get_challenge().award.unwrap();
    assert!(!award.paid && !award.in_flight);

    call_at("anyone.testnet", NOW + 3, NearToken::from_yoctonear(0));
    contract.claim_award();
    assert_eq!(transfers(), [(account("contributor.testnet"), near(5))]);
    assert!(contract.get_challenge().award.unwrap().in_flight);
}

#[test]
#[should_panic(expected = "a payment is already in flight")]
fn an_award_is_not_sent_twice_while_a_payment_is_in_flight() {
    let mut contract = open_challenge(5);
    let id = submit_at(&mut contract, "contributor.testnet", NOW);
    settle_at(&mut contract, id, NOW + 1, &passing_verdict());
    call_at("contributor.testnet", NOW + 2, NearToken::from_yoctonear(0));
    contract.claim_award();
}

#[test]
fn the_owner_may_withdraw_a_draft_bounty() {
    let mut contract = new_contract();
    call_at("owner.testnet", NOW, near(3));
    contract.fund();
    call_at("owner.testnet", NOW, NearToken::from_yoctonear(0));
    contract.withdraw_bounty();
    assert_eq!(transfers(), [(account("owner.testnet"), near(3))]);
    let challenge = contract.get_challenge();
    assert_eq!(challenge.status, ChallengeStatus::Draft);
    assert_eq!(challenge.bounty, NearToken::from_yoctonear(0));
}

#[test]
#[should_panic(expected = "the challenge is open until its deadline")]
fn an_open_bounty_cannot_be_withdrawn_before_the_deadline() {
    let mut contract = open_challenge(5);
    call_at("owner.testnet", CLOSES_AT - 1, NearToken::from_yoctonear(0));
    contract.withdraw_bounty();
}

#[test]
#[should_panic(expected = "evaluations submitted before the deadline are still pending")]
fn the_bounty_waits_for_pending_evaluations() {
    let mut contract = open_challenge(5);
    submit_at(&mut contract, "contributor.testnet", CLOSES_AT - 1);
    call_at("owner.testnet", CLOSES_AT, NearToken::from_yoctonear(0));
    contract.withdraw_bounty();
}

#[test]
#[should_panic(expected = "call advance_award first")]
fn the_bounty_waits_until_every_settled_evaluation_is_checked() {
    let mut contract = open_challenge(5);
    let first = submit_at(&mut contract, "alice.testnet", NOW);
    for _ in 0..AWARD_CHECKS_PER_CALL {
        let id = submit_at(&mut contract, "bob.testnet", NOW);
        settle_at(&mut contract, id, NOW + 1, &failing_verdict());
    }
    settle_at(&mut contract, first, NOW + 2, &failing_verdict());
    call_at("owner.testnet", CLOSES_AT, NearToken::from_yoctonear(0));
    contract.withdraw_bounty();
}

#[test]
fn an_unwon_bounty_returns_to_the_owner_after_the_deadline() {
    let mut contract = open_challenge(5);
    let id = submit_at(&mut contract, "contributor.testnet", NOW);
    let raw = verdict(
        false,
        &["gate_accuracy"],
        &sha256_hex(RULES.as_bytes()),
        &sha256_hex(CONFIG.as_bytes()),
        TEST_SET_SHA,
    );
    settle_at(&mut contract, id, NOW + 1, &raw);

    call_at("owner.testnet", CLOSES_AT, NearToken::from_yoctonear(0));
    contract.withdraw_bounty();
    assert_eq!(transfers(), [(account("owner.testnet"), near(5))]);
    let challenge = contract.get_challenge();
    assert_eq!(challenge.status, ChallengeStatus::Closed);
    assert_eq!(challenge.bounty, NearToken::from_yoctonear(0));
}

#[test]
fn a_failed_withdrawal_returns_to_the_bounty() {
    let mut contract = new_contract();
    call_at("owner.testnet", NOW, near(3));
    contract.fund();
    call_at("owner.testnet", NOW, NearToken::from_yoctonear(0));
    contract.withdraw_bounty();
    callback_at(NOW + 1, PromiseResult::Failed);
    contract.on_bounty_withdrawn(near(3));
    assert_eq!(contract.get_challenge().bounty, near(3));
}

#[test]
#[should_panic(expected = "the challenge is closed")]
fn a_closed_challenge_takes_no_more_funds() {
    let mut contract = open_challenge(5);
    call_at("owner.testnet", CLOSES_AT, NearToken::from_yoctonear(0));
    contract.withdraw_bounty();
    call_at("owner.testnet", CLOSES_AT + 1, near(1));
    contract.fund();
}

// Paying a winner into NEAR Intents.

const REGISTRATION: NearToken = NearToken::from_micronear(1_250);

fn intents_route() -> IntentsRoute {
    IntentsRoute {
        wrap: account("wrap.testnet"),
        verifier: account("intents.testnet"),
    }
}

fn submit_paid_at(contract: &mut Contract, submitter: &str, time: u64, payout: Payout) -> u32 {
    call_at(submitter, time, NearToken::from_millinear(35));
    let _ = contract.submit(CONFIG.into(), Some(payout));
    contract.get_challenge().evaluations - 1
}

/// A challenge with an Intents route whose `bounty` NEAR was won by
/// contributor.testnet, paid the way they asked.
fn won_on_intents_challenge(bounty: u128, payout: Payout) -> Contract {
    let mut contract = new_contract_with(Some(intents_route()));
    call_at("owner.testnet", NOW, near(bounty));
    contract.fund();
    call_at("owner.testnet", NOW, NearToken::from_yoctonear(0));
    contract.open(U64(CLOSES_AT));
    let id = submit_paid_at(&mut contract, "contributor.testnet", NOW, payout);
    settle_at(&mut contract, id, NOW + 1, &passing_verdict());
    contract
}

/// `claim_award` called by anyone, with `tgas` attached.
fn claim_with(contract: &mut Contract, time: u64, tgas: u64) {
    let mut ctx = context("anyone.testnet");
    ctx.block_timestamp(time)
        .attached_deposit(NearToken::from_yoctonear(0))
        .prepaid_gas(Gas::from_tgas(tgas));
    testing_env!(ctx.build());
    contract.claim_award();
}

fn calls_to(receiver: &str) -> Vec<(String, NearToken, serde_json::Value)> {
    function_calls()
        .into_iter()
        .filter(|(to, ..)| to == &account(receiver))
        .map(|(_, method, deposit, args)| (method, deposit, args))
        .collect()
}

fn award(contract: &Contract) -> Award {
    contract.get_challenge().award.expect("an award")
}

fn yocto_json(amount: NearToken) -> Vec<u8> {
    format!("\"{}\"", amount.as_yoctonear()).into_bytes()
}

#[test]
#[should_panic(expected = "this challenge cannot pay into NEAR Intents")]
fn a_challenge_without_a_route_refuses_an_intents_payout() {
    let mut contract = open_challenge(5);
    submit_paid_at(&mut contract, "contributor.testnet", NOW, Payout::Intents);
}

#[test]
fn each_submission_records_how_its_submitter_wants_to_be_paid() {
    let mut contract = new_contract_with(Some(intents_route()));
    call_at("owner.testnet", NOW, NearToken::from_yoctonear(0));
    contract.open(U64(CLOSES_AT));
    let by_default = submit_at(&mut contract, "first.testnet", NOW);
    let into_intents = submit_paid_at(&mut contract, "second.testnet", NOW, Payout::Intents);
    assert!(get_logs()
        .iter()
        .any(|log| log.contains("\"event\":\"evaluation_requested\"")
            && log.contains("\"payout\":\"Intents\"")));

    let payout = |id| contract.get_evaluation(id).unwrap().evaluation.payout;
    assert_eq!(payout(by_default), Payout::Near);
    assert_eq!(payout(into_intents), Payout::Intents);
    assert_eq!(contract.get_challenge().intents, Some(intents_route()));
}

#[test]
fn a_near_winner_on_a_challenge_with_a_route_is_still_paid_with_the_verdict() {
    let contract = won_on_intents_challenge(5, Payout::Near);
    assert_eq!(transfers(), [(account("contributor.testnet"), near(5))]);
    assert!(calls_to("wrap.testnet").is_empty());
    assert!(award(&contract).in_flight);
}

#[test]
fn an_intents_winner_is_paid_by_a_claim_not_by_the_verdict() {
    let contract = won_on_intents_challenge(5, Payout::Intents);
    assert!(get_logs()
        .iter()
        .any(|log| log.contains("\"event\":\"bounty_awarded\"")
            && log.contains("\"payout\":\"Intents\"")));
    let award = award(&contract);
    assert_eq!(award.payout, Payout::Intents);
    assert!(!award.paid && !award.in_flight);
    assert!(transfers().is_empty());
    assert!(calls_to("wrap.testnet").is_empty());
}

#[test]
#[should_panic(expected = "attach at least 160 Tgas to pay into NEAR Intents")]
fn an_intents_claim_needs_the_gas_for_the_deposit() {
    let mut contract = won_on_intents_challenge(5, Payout::Intents);
    claim_with(&mut contract, NOW + 2, 150);
}

#[test]
fn a_claim_wraps_the_award_and_deposits_it_into_the_winners_intents_balance() {
    let mut contract = won_on_intents_challenge(5, Payout::Intents);
    claim_with(&mut contract, NOW + 2, 200);
    let deposit = near(5).saturating_sub(REGISTRATION);
    assert_eq!(
        calls_to("wrap.testnet"),
        [
            (
                "storage_deposit".to_string(),
                REGISTRATION,
                json!({ "account_id": "challenge.bakeoff.testnet", "registration_only": true }),
            ),
            ("near_deposit".to_string(), deposit, json!({})),
            (
                "ft_transfer_call".to_string(),
                NearToken::from_yoctonear(1),
                json!({
                    "receiver_id": "intents.testnet",
                    "amount": deposit.as_yoctonear().to_string(),
                    "msg": "contributor.testnet",
                }),
            ),
        ]
    );
    assert!(transfers().is_empty());
    assert!(award(&contract).in_flight);

    callback_at(NOW + 3, PromiseResult::Successful(yocto_json(deposit)));
    contract.on_intents_deposit(U128(deposit.as_yoctonear()));
    let award = award(&contract);
    assert!(award.paid && !award.in_flight);
    assert_eq!(award.to_intents, deposit);
    assert_eq!(award.fee, REGISTRATION);
    assert!(award.wrapped.is_zero());
    assert!(get_logs()
        .iter()
        .any(|log| log.contains("\"event\":\"award_paid\"") && log.contains("\"to\":\"intents\"")));
}

#[test]
fn wnear_the_verifier_refuses_is_unwrapped_and_paid_as_near() {
    let mut contract = won_on_intents_challenge(5, Payout::Intents);
    claim_with(&mut contract, NOW + 2, 200);
    let deposit = near(5).saturating_sub(REGISTRATION);
    let kept = near(1);
    let refused = deposit.saturating_sub(kept);

    callback_at(NOW + 3, PromiseResult::Successful(yocto_json(kept)));
    contract.on_intents_deposit(U128(deposit.as_yoctonear()));
    let owed = award(&contract);
    assert!(!owed.paid && !owed.in_flight);
    assert_eq!(owed.payout, Payout::Near);
    assert_eq!(
        (owed.to_intents, owed.fee, owed.wrapped),
        (kept, REGISTRATION, refused)
    );
    assert!(get_logs()
        .iter()
        .any(|log| log.contains("\"event\":\"award_payment_failed\"")
            && log.contains("\"returned_as\":\"wNEAR\"")));

    // The rest is NEAR now, so the claim needs no more than an ordinary one.
    claim_with(&mut contract, NOW + 4, 50);
    assert_eq!(
        calls_to("wrap.testnet"),
        [(
            "near_withdraw".to_string(),
            NearToken::from_yoctonear(1),
            json!({ "amount": refused.as_yoctonear().to_string() }),
        )]
    );
    callback_at(NOW + 5, PromiseResult::Successful(Vec::new()));
    contract.on_award_unwrapped(U128(refused.as_yoctonear()));
    assert_eq!(transfers(), [(account("contributor.testnet"), refused)]);
    assert!(award(&contract).wrapped.is_zero());

    callback_at(NOW + 6, PromiseResult::Successful(Vec::new()));
    contract.on_award_paid();
    let paid = award(&contract);
    assert!(paid.paid && !paid.in_flight);
    // The winner has the award less the token's registration: part in Intents, the rest in NEAR.
    assert_eq!(
        paid.to_intents.saturating_add(refused),
        near(5).saturating_sub(REGISTRATION)
    );
}

#[test]
fn a_failed_unwrap_keeps_the_wnear_owed_for_the_next_claim() {
    let mut contract = won_on_intents_challenge(5, Payout::Intents);
    claim_with(&mut contract, NOW + 2, 200);
    let deposit = near(5).saturating_sub(REGISTRATION);
    callback_at(
        NOW + 3,
        PromiseResult::Successful(yocto_json(NearToken::from_yoctonear(0))),
    );
    contract.on_intents_deposit(U128(deposit.as_yoctonear()));

    claim_with(&mut contract, NOW + 4, 50);
    callback_at(NOW + 5, PromiseResult::Failed);
    contract.on_award_unwrapped(U128(deposit.as_yoctonear()));
    let owed = award(&contract);
    assert!(!owed.paid && !owed.in_flight);
    assert_eq!(owed.wrapped, deposit);

    claim_with(&mut contract, NOW + 6, 50);
    assert_eq!(calls_to("wrap.testnet").len(), 1);
}

#[test]
fn a_deposit_that_fails_as_a_whole_leaves_the_award_owed_in_near() {
    let mut contract = won_on_intents_challenge(5, Payout::Intents);
    claim_with(&mut contract, NOW + 2, 200);
    callback_at(NOW + 3, PromiseResult::Failed);
    contract.on_intents_deposit(U128(near(5).saturating_sub(REGISTRATION).as_yoctonear()));
    let owed = award(&contract);
    assert!(!owed.paid && !owed.in_flight);
    assert_eq!(owed.payout, Payout::Near);
    // Nothing moved, so nothing was spent on registration.
    assert!(owed.fee.is_zero() && owed.to_intents.is_zero() && owed.wrapped.is_zero());

    claim_with(&mut contract, NOW + 4, 50);
    assert_eq!(transfers(), [(account("contributor.testnet"), near(5))]);
    assert!(calls_to("wrap.testnet").is_empty());
}

#[test]
#[should_panic(expected = "a payment is already in flight")]
fn an_intents_deposit_cannot_be_claimed_twice_at_once() {
    let mut contract = won_on_intents_challenge(5, Payout::Intents);
    claim_with(&mut contract, NOW + 2, 200);
    claim_with(&mut contract, NOW + 2, 200);
}

fn fee(bps: u16) -> ServiceFee {
    ServiceFee {
        account: account("board.testnet"),
        bps,
    }
}

/// A challenge deployed with a service fee of `bps`, funded with `bounty` NEAR and opened.
fn open_challenge_with_fee(bounty: u128, bps: u16, intents: Option<IntentsRoute>) -> Contract {
    let mut contract = new_contract_full(intents, Some(fee(bps)));
    call_at("owner.testnet", NOW, near(bounty));
    contract.fund();
    call_at("owner.testnet", NOW, NearToken::from_yoctonear(0));
    contract.open(U64(CLOSES_AT));
    contract
}

fn milli(amount: u128) -> NearToken {
    NearToken::from_millinear(amount)
}

#[test]
fn the_service_fee_is_fixed_at_deployment_and_shown() {
    let contract = new_contract_full(None, Some(fee(250)));
    assert_eq!(contract.get_challenge().service_fee, Some(fee(250)));
    assert_eq!(new_contract().get_challenge().service_fee, None);
}

#[test]
#[should_panic(expected = "the service fee is between 1 and 1000 basis points (10%)")]
fn the_service_fee_is_at_most_ten_percent() {
    new_contract_full(None, Some(fee(1_001)));
}

#[test]
#[should_panic(expected = "the service fee is between 1 and 1000 basis points (10%)")]
fn a_zero_service_fee_is_refused() {
    new_contract_full(None, Some(fee(0)));
}

#[test]
#[should_panic(expected = "the service fee must go to another account")]
fn the_service_fee_cannot_go_to_the_challenge_itself() {
    testing_env!(context("owner.testnet").build());
    new_contract_full(
        None,
        Some(ServiceFee {
            account: account("challenge.bakeoff.testnet"),
            bps: 250,
        }),
    );
}

#[test]
fn the_fee_is_a_share_of_the_bounty_rounded_down() {
    assert_eq!(fee(250).of(near(5)), milli(125));
    assert_eq!(fee(1_000).of(near(1)), milli(100));
    assert_eq!(
        fee(250).of(NearToken::from_yoctonear(10_039)),
        NearToken::from_yoctonear(250)
    );
    assert_eq!(
        fee(1).of(NearToken::from_yoctonear(9_999)),
        NearToken::from_yoctonear(0)
    );
}

#[test]
fn a_won_bounty_pays_the_fee_and_the_rest_to_the_winner() {
    let mut contract = open_challenge_with_fee(5, 250, None);
    let id = submit_at(&mut contract, "contributor.testnet", NOW);
    settle_at(&mut contract, id, NOW + 1, &passing_verdict());
    assert_eq!(
        transfers(),
        [
            (account("board.testnet"), milli(125)),
            (account("contributor.testnet"), milli(4_875)),
        ]
    );
    let won = award(&contract);
    assert_eq!(won.amount, near(5));
    assert_eq!(won.service_fee, milli(125));
    assert!(won.service_fee_sent);
    assert!(get_logs()
        .iter()
        .any(|log| log.contains("\"event\":\"bounty_awarded\"")
            && log.contains(&format!(
                "\"service_fee\":\"{}\"",
                milli(125).as_yoctonear()
            ))));

    callback_at(NOW + 2, PromiseResult::Successful(Vec::new()));
    contract.on_service_fee_paid();
    assert!(award(&contract).service_fee_sent);
    assert!(get_logs()
        .iter()
        .any(|log| log.contains("\"event\":\"service_fee_paid\"")));
    callback_at(NOW + 2, PromiseResult::Successful(Vec::new()));
    contract.on_award_paid();
    assert!(award(&contract).paid);
}

#[test]
fn a_failed_fee_transfer_can_be_sent_again_by_anyone() {
    let mut contract = open_challenge_with_fee(5, 250, None);
    let id = submit_at(&mut contract, "contributor.testnet", NOW);
    settle_at(&mut contract, id, NOW + 1, &passing_verdict());
    callback_at(NOW + 2, PromiseResult::Failed);
    contract.on_service_fee_paid();
    assert!(!award(&contract).service_fee_sent);
    assert!(get_logs()
        .iter()
        .any(|log| log.contains("\"event\":\"service_fee_payment_failed\"")));

    call_at("anyone.testnet", NOW + 3, NearToken::from_yoctonear(0));
    contract.claim_service_fee();
    assert_eq!(transfers(), [(account("board.testnet"), milli(125))]);
    assert!(award(&contract).service_fee_sent);
}

#[test]
#[should_panic(expected = "the service fee has been sent")]
fn a_fee_is_not_sent_twice() {
    let mut contract = open_challenge_with_fee(5, 250, None);
    let id = submit_at(&mut contract, "contributor.testnet", NOW);
    settle_at(&mut contract, id, NOW + 1, &passing_verdict());
    call_at("anyone.testnet", NOW + 2, NearToken::from_yoctonear(0));
    contract.claim_service_fee();
}

#[test]
#[should_panic(expected = "this award has no service fee")]
fn there_is_no_fee_to_claim_without_one() {
    let mut contract = open_challenge(5);
    let id = submit_at(&mut contract, "contributor.testnet", NOW);
    settle_at(&mut contract, id, NOW + 1, &passing_verdict());
    call_at("anyone.testnet", NOW + 2, NearToken::from_yoctonear(0));
    contract.claim_service_fee();
}

#[test]
fn a_retried_award_payment_still_leaves_out_the_fee() {
    let mut contract = open_challenge_with_fee(5, 250, None);
    let id = submit_at(&mut contract, "contributor.testnet", NOW);
    settle_at(&mut contract, id, NOW + 1, &passing_verdict());
    callback_at(NOW + 2, PromiseResult::Failed);
    contract.on_award_paid();
    call_at("anyone.testnet", NOW + 3, NearToken::from_yoctonear(0));
    contract.claim_award();
    assert_eq!(
        transfers(),
        [(account("contributor.testnet"), milli(4_875))]
    );
}

#[test]
fn no_fee_is_taken_when_nobody_wins() {
    let mut contract = open_challenge_with_fee(5, 250, None);
    let id = submit_at(&mut contract, "contributor.testnet", NOW);
    settle_at(&mut contract, id, NOW + 1, &failing_verdict());
    call_at("owner.testnet", CLOSES_AT, NearToken::from_yoctonear(0));
    contract.withdraw_bounty();
    assert_eq!(transfers(), [(account("owner.testnet"), near(5))]);
}

#[test]
fn an_intents_payout_deposits_the_bounty_less_the_fee() {
    let mut contract = open_challenge_with_fee(5, 250, Some(intents_route()));
    let id = submit_paid_at(&mut contract, "contributor.testnet", NOW, Payout::Intents);
    settle_at(&mut contract, id, NOW + 1, &passing_verdict());
    // The verdict's callback sends the fee; the reward waits for a claim.
    assert_eq!(transfers(), [(account("board.testnet"), milli(125))]);

    claim_with(&mut contract, NOW + 2, 200);
    let deposit = milli(4_875).saturating_sub(REGISTRATION);
    assert!(calls_to("wrap.testnet")
        .iter()
        .any(|(method, amount, _)| method == "near_deposit" && *amount == deposit));
    callback_at(NOW + 3, PromiseResult::Successful(yocto_json(deposit)));
    contract.on_intents_deposit(U128(deposit.as_yoctonear()));
    let won = award(&contract);
    assert!(won.paid);
    assert_eq!(
        won.to_intents
            .saturating_add(won.fee)
            .saturating_add(won.service_fee),
        near(5)
    );
}

// A sealed Bearer vault as a prize.

const BEARER: &str = "bearer.testnet";
const VAULT: &str = "46";

/// A draft that takes vaults from bearer.testnet.
fn vault_challenge() -> Contract {
    deploy(None, None, Some(account(BEARER)))
}

/// The hook `nft_contract` calls after moving `token_id` here, sent by `sender` from its own holdings.
fn transfer_in(contract: &mut Contract, nft_contract: &str, sender: &str, token_id: &str) -> bool {
    call_at(nft_contract, NOW, NearToken::from_yoctonear(0));
    contract.nft_on_transfer(
        account(sender),
        account(sender),
        token_id.into(),
        String::new(),
    )
}

/// A challenge with vault 46 escrowed and `bounty` NEAR funded, opened until `CLOSES_AT`.
fn open_vault_challenge(bounty: u128) -> Contract {
    let mut contract = vault_challenge();
    assert!(!transfer_in(&mut contract, BEARER, "owner.testnet", VAULT));
    if bounty > 0 {
        call_at("owner.testnet", NOW, near(bounty));
        contract.fund();
    }
    call_at("owner.testnet", NOW, NearToken::from_yoctonear(0));
    contract.open(U64(CLOSES_AT));
    contract
}

fn escrowed(contract: &Contract) -> VaultPrize {
    contract.get_challenge().vault.expect("a vault")
}

/// The `nft_transfer` calls the last call made to the Bearer contract, as (receiver, token, deposit).
fn vault_transfers() -> Vec<(String, String, NearToken)> {
    calls_to(BEARER)
        .into_iter()
        .filter(|(method, ..)| method == "nft_transfer")
        .map(|(_, deposit, args)| {
            (
                args["receiver_id"].as_str().unwrap().to_string(),
                args["token_id"].as_str().unwrap().to_string(),
                deposit,
            )
        })
        .collect()
}

fn vault_sent(contract: &mut Contract, time: u64, result: PromiseResult) {
    callback_at(time, result);
    contract.on_vault_sent();
}

/// `claim_vault` or `withdraw_vault`'s caller, with `tgas` attached.
fn call_with_gas(predecessor: &str, time: u64, tgas: u64) {
    let mut ctx = context(predecessor);
    ctx.block_timestamp(time)
        .attached_deposit(NearToken::from_yoctonear(0))
        .prepaid_gas(Gas::from_tgas(tgas));
    testing_env!(ctx.build());
}

fn logged(event: &str) -> bool {
    get_logs()
        .iter()
        .any(|log| log.contains(&format!("\"event\":\"{event}\"")))
}

#[test]
fn the_owner_escrows_a_vault_in_a_draft() {
    let mut contract = vault_challenge();
    assert_eq!(contract.get_challenge().bearer, Some(account(BEARER)));
    let returned = transfer_in(&mut contract, BEARER, "owner.testnet", VAULT);
    assert!(!returned, "the vault is kept");
    assert_eq!(
        escrowed(&contract),
        VaultPrize {
            token_id: VAULT.into(),
            escrowed_at: U64(NOW),
            to: None,
            in_flight: false,
            delivered: false,
        }
    );
    assert!(logged("vault_escrowed"));
}

#[test]
fn a_token_from_another_nft_contract_is_handed_back() {
    let mut contract = vault_challenge();
    assert!(transfer_in(
        &mut contract,
        "other-nft.testnet",
        "owner.testnet",
        VAULT
    ));
    assert_eq!(contract.get_challenge().vault, None);
    assert!(!logged("vault_escrowed"));
    assert!(get_logs()[0].contains("only from its Bearer contract"));
}

#[test]
fn a_vault_from_anyone_but_the_owner_is_handed_back() {
    let mut contract = vault_challenge();
    assert!(transfer_in(&mut contract, BEARER, "mallory.testnet", VAULT));
    // Sent by the owner, but from someone else's holdings: also refused.
    call_at(BEARER, NOW, NearToken::from_yoctonear(0));
    assert!(contract.nft_on_transfer(
        account("owner.testnet"),
        account("mallory.testnet"),
        VAULT.into(),
        String::new()
    ));
    assert_eq!(contract.get_challenge().vault, None);
    assert!(get_logs()[0].contains("only the challenge owner can escrow a vault"));
}

#[test]
fn a_vault_after_opening_is_handed_back() {
    let mut contract = vault_challenge();
    call_at("owner.testnet", NOW, NearToken::from_yoctonear(0));
    contract.open(U64(CLOSES_AT));
    assert!(transfer_in(&mut contract, BEARER, "owner.testnet", VAULT));
    assert_eq!(contract.get_challenge().vault, None);
    assert!(get_logs()[0].contains("before the challenge opens"));
}

#[test]
fn a_second_vault_is_handed_back() {
    let mut contract = vault_challenge();
    assert!(!transfer_in(&mut contract, BEARER, "owner.testnet", VAULT));
    assert!(transfer_in(&mut contract, BEARER, "owner.testnet", "47"));
    assert_eq!(escrowed(&contract).token_id, VAULT);
}

#[test]
fn a_challenge_without_a_bearer_contract_takes_no_vault() {
    let mut contract = new_contract();
    assert_eq!(contract.get_challenge().bearer, None);
    assert!(transfer_in(&mut contract, BEARER, "owner.testnet", VAULT));
    assert_eq!(contract.get_challenge().vault, None);
}

#[test]
#[should_panic(expected = "the Bearer contract must be another account")]
fn the_bearer_contract_must_be_another_account() {
    deploy(None, None, Some(account("challenge.bakeoff.testnet")));
}

#[test]
fn opening_records_the_vault_prize() {
    open_vault_challenge(5);
    let opened = get_logs()
        .into_iter()
        .find(|log| log.contains("\"event\":\"challenge_opened\""))
        .expect("challenge_opened");
    assert!(opened.contains(r#""vault":{"contract":"bearer.testnet","token_id":"46"}"#));
}

#[test]
fn the_winner_is_sent_the_vault_with_the_award() {
    let mut contract = open_vault_challenge(5);
    let id = submit_at(&mut contract, "contributor.testnet", NOW);
    settle_at(&mut contract, id, NOW + 1, &passing_verdict());
    assert_eq!(transfers(), [(account("contributor.testnet"), near(5))]);
    assert_eq!(
        vault_transfers(),
        [(
            "contributor.testnet".to_string(),
            VAULT.to_string(),
            NearToken::from_yoctonear(1)
        )]
    );
    let vault = escrowed(&contract);
    assert_eq!(vault.to, Some(account("contributor.testnet")));
    assert!(vault.in_flight && !vault.delivered);
    assert!(get_logs().iter().any(
        |log| log.contains("\"event\":\"bounty_awarded\"") && log.contains("\"vault\":\"46\"")
    ));

    vault_sent(
        &mut contract,
        NOW + 2,
        PromiseResult::Successful(Vec::new()),
    );
    let vault = escrowed(&contract);
    assert!(vault.delivered && !vault.in_flight);
    assert!(logged("vault_delivered"));
    assert_eq!(contract.get_challenge().status, ChallengeStatus::Awarded);
}

#[test]
fn a_vault_alone_can_be_the_prize() {
    let mut contract = open_vault_challenge(0);
    let id = submit_at(&mut contract, "contributor.testnet", NOW);
    settle_at(&mut contract, id, NOW + 1, &passing_verdict());
    assert!(transfers().is_empty());
    assert_eq!(vault_transfers().len(), 1);
    let won = award(&contract);
    assert!(won.paid);
    assert_eq!(won.amount, NearToken::from_yoctonear(0));
}

#[test]
fn a_verdict_without_the_gas_leaves_the_vault_for_anyone_to_send() {
    let mut contract = open_vault_challenge(5);
    let id = submit_at(&mut contract, "contributor.testnet", NOW);
    // Only the callback's own 30 Tgas, as from a submission sent with the 220 Tgas minimum.
    let mut ctx = context("challenge.bakeoff.testnet");
    ctx.block_timestamp(NOW + 1)
        .attached_deposit(NearToken::from_yoctonear(0))
        .prepaid_gas(RESULT_CALLBACK_GAS);
    testing_env!(
        ctx.build(),
        near_sdk::test_vm_config(),
        RuntimeFeesConfig::test(),
        Default::default(),
        vec![PromiseResult::Successful(passing_verdict().into_bytes())]
    );
    contract.on_evaluation_result(id);
    assert_eq!(transfers(), [(account("contributor.testnet"), near(5))]);
    assert!(vault_transfers().is_empty());
    let vault = escrowed(&contract);
    assert_eq!(vault.to, Some(account("contributor.testnet")));
    assert!(!vault.in_flight && !vault.delivered);

    call_with_gas("anyone.testnet", NOW + 2, 50);
    contract.claim_vault();
    assert_eq!(
        vault_transfers(),
        [(
            "contributor.testnet".to_string(),
            VAULT.to_string(),
            NearToken::from_yoctonear(1)
        )]
    );
    assert!(escrowed(&contract).in_flight);
}

#[test]
fn a_failed_vault_transfer_stays_owed_to_the_winner() {
    let mut contract = open_vault_challenge(5);
    let id = submit_at(&mut contract, "contributor.testnet", NOW);
    settle_at(&mut contract, id, NOW + 1, &passing_verdict());
    vault_sent(&mut contract, NOW + 2, PromiseResult::Failed);
    let vault = escrowed(&contract);
    assert_eq!(vault.to, Some(account("contributor.testnet")));
    assert!(!vault.in_flight && !vault.delivered);
    assert!(logged("vault_delivery_failed"));

    call_with_gas("anyone.testnet", NOW + 3, 50);
    contract.claim_vault();
    assert_eq!(vault_transfers()[0].0, "contributor.testnet");
    vault_sent(
        &mut contract,
        NOW + 4,
        PromiseResult::Successful(Vec::new()),
    );
    assert!(escrowed(&contract).delivered);
}

#[test]
#[should_panic(expected = "the vault is already on its way")]
fn the_vault_is_not_sent_twice_while_in_flight() {
    let mut contract = open_vault_challenge(5);
    let id = submit_at(&mut contract, "contributor.testnet", NOW);
    settle_at(&mut contract, id, NOW + 1, &passing_verdict());
    call_with_gas("anyone.testnet", NOW + 2, 50);
    contract.claim_vault();
}

#[test]
#[should_panic(expected = "the vault has been delivered")]
fn a_delivered_vault_is_not_sent_again() {
    let mut contract = open_vault_challenge(5);
    let id = submit_at(&mut contract, "contributor.testnet", NOW);
    settle_at(&mut contract, id, NOW + 1, &passing_verdict());
    vault_sent(
        &mut contract,
        NOW + 2,
        PromiseResult::Successful(Vec::new()),
    );
    call_with_gas("anyone.testnet", NOW + 3, 50);
    contract.claim_vault();
}

#[test]
#[should_panic(expected = "the vault is still the challenge's prize")]
fn nobody_can_claim_a_vault_before_it_is_won() {
    let mut contract = open_vault_challenge(5);
    call_with_gas("contributor.testnet", NOW + 1, 50);
    contract.claim_vault();
}

#[test]
#[should_panic(expected = "attach at least 50 Tgas to send the vault")]
fn a_vault_claim_needs_the_gas_to_send_it() {
    let mut contract = open_vault_challenge(5);
    let id = submit_at(&mut contract, "contributor.testnet", NOW);
    settle_at(&mut contract, id, NOW + 1, &passing_verdict());
    vault_sent(&mut contract, NOW + 2, PromiseResult::Failed);
    call_with_gas("anyone.testnet", NOW + 3, 30);
    contract.claim_vault();
}

#[test]
fn an_unwon_vault_returns_to_the_owner_after_the_deadline() {
    let mut contract = open_vault_challenge(5);
    let id = submit_at(&mut contract, "contributor.testnet", NOW);
    settle_at(&mut contract, id, NOW + 1, &failing_verdict());
    assert!(vault_transfers().is_empty());

    call_with_gas("owner.testnet", CLOSES_AT, 50);
    contract.withdraw_vault();
    assert_eq!(
        vault_transfers(),
        [(
            "owner.testnet".to_string(),
            VAULT.to_string(),
            NearToken::from_yoctonear(1)
        )]
    );
    assert_eq!(contract.get_challenge().status, ChallengeStatus::Closed);
    assert!(logged("challenge_closed") && logged("vault_withdrawn"));
    vault_sent(
        &mut contract,
        CLOSES_AT + 1,
        PromiseResult::Successful(Vec::new()),
    );
    let vault = escrowed(&contract);
    assert!(vault.delivered);
    assert_eq!(vault.to, Some(account("owner.testnet")));

    // The vault closed the challenge; the bounty can still be taken back after it.
    call_at("owner.testnet", CLOSES_AT + 2, NearToken::from_yoctonear(0));
    contract.withdraw_bounty();
    assert_eq!(transfers(), [(account("owner.testnet"), near(5))]);
}

#[test]
#[should_panic(expected = "the challenge is open until its deadline")]
fn an_open_vault_cannot_be_withdrawn_before_the_deadline() {
    let mut contract = open_vault_challenge(5);
    call_with_gas("owner.testnet", CLOSES_AT - 1, 50);
    contract.withdraw_vault();
}

#[test]
#[should_panic(expected = "evaluations submitted before the deadline are still pending")]
fn the_vault_waits_for_pending_evaluations() {
    let mut contract = open_vault_challenge(5);
    submit_at(&mut contract, "contributor.testnet", CLOSES_AT - 1);
    call_with_gas("owner.testnet", CLOSES_AT, 50);
    contract.withdraw_vault();
}

#[test]
#[should_panic(expected = "only the challenge owner may do this")]
fn only_the_owner_withdraws_the_vault() {
    let mut contract = open_vault_challenge(5);
    call_with_gas("contributor.testnet", CLOSES_AT, 50);
    contract.withdraw_vault();
}

#[test]
#[should_panic(expected = "the challenge is closed")]
fn a_won_vault_cannot_be_withdrawn() {
    let mut contract = open_vault_challenge(5);
    let id = submit_at(&mut contract, "contributor.testnet", NOW);
    settle_at(&mut contract, id, NOW + 1, &passing_verdict());
    call_with_gas("owner.testnet", CLOSES_AT, 50);
    contract.withdraw_vault();
}

#[test]
fn the_owner_may_take_back_a_draft_vault_and_escrow_another() {
    let mut contract = vault_challenge();
    assert!(!transfer_in(&mut contract, BEARER, "owner.testnet", VAULT));
    call_with_gas("owner.testnet", NOW, 50);
    contract.withdraw_vault();
    assert_eq!(vault_transfers()[0].0, "owner.testnet");
    assert_eq!(contract.get_challenge().status, ChallengeStatus::Draft);
    vault_sent(
        &mut contract,
        NOW + 1,
        PromiseResult::Successful(Vec::new()),
    );
    assert_eq!(contract.get_challenge().vault, None);
    assert!(!transfer_in(&mut contract, BEARER, "owner.testnet", "47"));
    assert_eq!(escrowed(&contract).token_id, "47");
}

#[test]
#[should_panic(expected = "the vault is on its way back to the owner")]
fn a_challenge_cannot_open_while_its_vault_is_going_back() {
    let mut contract = vault_challenge();
    assert!(!transfer_in(&mut contract, BEARER, "owner.testnet", VAULT));
    call_with_gas("owner.testnet", NOW, 50);
    contract.withdraw_vault();
    call_at("owner.testnet", NOW, NearToken::from_yoctonear(0));
    contract.open(U64(CLOSES_AT));
}

#[test]
fn a_bounty_whose_withdrawal_failed_can_be_withdrawn_again_once_closed() {
    let mut contract = open_challenge(5);
    call_at("owner.testnet", CLOSES_AT, NearToken::from_yoctonear(0));
    contract.withdraw_bounty();
    callback_at(CLOSES_AT + 1, PromiseResult::Failed);
    contract.on_bounty_withdrawn(near(5));
    call_at("owner.testnet", CLOSES_AT + 2, NearToken::from_yoctonear(0));
    contract.withdraw_bounty();
    assert_eq!(transfers(), [(account("owner.testnet"), near(5))]);
}

/// Bearer lets the holder of a vault open it, and an opened vault can request withdrawal
/// signatures. While this contract holds a vault it is that holder, so it must never ask.
#[test]
fn the_contract_never_asks_bearer_to_open_a_vault_or_withdraw() {
    let source = include_str!("lib.rs");
    for method in [
        "\"break_seal\"",
        "\"withdraw_btc\"",
        "\"withdraw_evm\"",
        "\"withdraw_sol\"",
    ] {
        assert!(!source.contains(method), "lib.rs calls {method}");
    }
    assert_eq!(source.matches("\"nft_transfer\"").count(), 1);
}

// Tokens sent with a plain nft_transfer, which the challenge can't keep or refuse.

/// The `nft_transfer` calls the last call made to `nft_contract`, as (receiver, token, deposit).
fn token_transfers(nft_contract: &str) -> Vec<(String, String, NearToken)> {
    calls_to(nft_contract)
        .into_iter()
        .filter(|(method, ..)| method == "nft_transfer")
        .map(|(_, deposit, args)| {
            (
                args["receiver_id"].as_str().unwrap().to_string(),
                args["token_id"].as_str().unwrap().to_string(),
                deposit,
            )
        })
        .collect()
}

#[test]
fn the_owner_returns_a_token_sent_by_mistake() {
    let mut contract = open_challenge(5);
    call_with_gas("owner.testnet", NOW, 50);
    contract.return_token(account("stray-nft.testnet"), "7".into());
    assert_eq!(
        token_transfers("stray-nft.testnet"),
        [(
            "owner.testnet".to_string(),
            "7".to_string(),
            NearToken::from_yoctonear(1)
        )]
    );
    callback_at(NOW + 1, PromiseResult::Successful(Vec::new()));
    contract.on_token_returned(account("stray-nft.testnet"), "7".into());
    assert!(logged("token_returned"));
    // Nothing else moves: the bounty and the challenge stay as they were.
    assert_eq!(contract.get_challenge().status, ChallengeStatus::Open);
    assert_eq!(contract.get_challenge().bounty, near(5));
}

#[test]
fn a_return_that_fails_is_recorded() {
    let mut contract = new_contract();
    call_with_gas("owner.testnet", NOW, 50);
    contract.return_token(account("stray-nft.testnet"), "7".into());
    callback_at(NOW + 1, PromiseResult::Failed);
    contract.on_token_returned(account("stray-nft.testnet"), "7".into());
    assert!(logged("token_return_failed") && !logged("token_returned"));
}

#[test]
#[should_panic(expected = "only the challenge owner may do this")]
fn only_the_owner_returns_tokens() {
    let mut contract = new_contract();
    call_with_gas("contributor.testnet", NOW, 50);
    contract.return_token(account("stray-nft.testnet"), "7".into());
}

#[test]
#[should_panic(expected = "attach at least 50 Tgas to return the token")]
fn a_return_needs_the_gas_to_send_the_token() {
    let mut contract = new_contract();
    call_with_gas("owner.testnet", NOW, 40);
    contract.return_token(account("stray-nft.testnet"), "7".into());
}

#[test]
#[should_panic(
    expected = "while the challenge holds its vault prize, no token on its Bearer contract can be returned"
)]
fn the_vault_prize_cannot_leave_as_a_returned_token() {
    let mut contract = open_vault_challenge(5);
    call_with_gas("owner.testnet", NOW, 50);
    contract.return_token(account(BEARER), VAULT.into());
}

/// Bearer may read "046" or "+46" as vault 46, so no id on the Bearer contract is accepted while
/// the prize is held, not only the prize's own spelling.
#[test]
#[should_panic(
    expected = "while the challenge holds its vault prize, no token on its Bearer contract can be returned"
)]
fn the_vault_prize_cannot_leave_under_another_spelling() {
    let mut contract = open_vault_challenge(5);
    call_with_gas("owner.testnet", NOW, 50);
    contract.return_token(account(BEARER), "046".into());
}

#[test]
#[should_panic(
    expected = "while the challenge holds its vault prize, no token on its Bearer contract can be returned"
)]
fn a_won_vault_still_owed_cannot_leave_as_a_returned_token() {
    let mut contract = open_vault_challenge(5);
    let id = submit_at(&mut contract, "contributor.testnet", NOW);
    settle_at(&mut contract, id, NOW + 1, &passing_verdict());
    vault_sent(&mut contract, NOW + 2, PromiseResult::Failed);
    assert_eq!(escrowed(&contract).to, Some(account("contributor.testnet")));
    call_with_gas("owner.testnet", NOW + 3, 50);
    contract.return_token(account(BEARER), VAULT.into());
}

#[test]
fn a_stray_vault_can_be_returned_once_the_prize_is_delivered() {
    let mut contract = open_vault_challenge(5);
    let id = submit_at(&mut contract, "contributor.testnet", NOW);
    settle_at(&mut contract, id, NOW + 1, &passing_verdict());
    vault_sent(
        &mut contract,
        NOW + 2,
        PromiseResult::Successful(Vec::new()),
    );
    assert!(escrowed(&contract).delivered);
    call_with_gas("owner.testnet", NOW + 3, 50);
    contract.return_token(account(BEARER), "47".into());
    assert_eq!(
        vault_transfers(),
        [(
            "owner.testnet".to_string(),
            "47".to_string(),
            NearToken::from_yoctonear(1)
        )]
    );
}

#[test]
fn a_challenge_without_a_vault_prize_returns_any_bearer_token() {
    let mut contract = vault_challenge();
    call_with_gas("owner.testnet", NOW, 50);
    contract.return_token(account(BEARER), VAULT.into());
    assert_eq!(vault_transfers()[0].0, "owner.testnet");
}
