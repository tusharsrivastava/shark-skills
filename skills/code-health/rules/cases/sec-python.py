# Rule tests for sec-python.yaml (opengrep scan --test). T-20261204-b883: a pickle round trip of a value in the same
# process reads no outside data.
import pickle


def load(blob):
    # ruleid: sec-unsafe-deserialize
    return pickle.loads(blob)


def copy_by_pickle(value):
    # ok: sec-unsafe-deserialize
    return pickle.loads(pickle.dumps(value))


def copy_by_pickle_protocol(value):
    # ok: sec-unsafe-deserialize
    return pickle.loads(pickle.dumps(value, protocol=pickle.HIGHEST_PROTOCOL))
