"""Agent-commerce transaction layer — the part between product research and a
completed order: checkout proposal, consent/policy, out-of-tab approval, payment
over an agent rail, receipt + audit trail.

Designed to be *called by* an assistant (Boski, Claude, GPT), not integrated into
one — the public seam (see service.py) is a small tool/API surface any assistant
can drive. That is the "generality" the brief rewards.
"""
